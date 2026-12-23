#define _GNU_SOURCE

#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <sys/mman.h>
#include <unistd.h>
#include <wayland-client.h>
#include "xdg-shell-client-protocol.h"

#define DEFAULT_W 320
#define DEFAULT_H 240
#define SOLID_XRGB 0xFF2B3A4Au
#define BTN_LEFT 0x110u
#define DND_COPY WL_DATA_DEVICE_MANAGER_DND_ACTION_COPY
#define DND_NONE WL_DATA_DEVICE_MANAGER_DND_ACTION_NONE

struct offer {
    struct wl_data_offer *wl;
    bool has_uri, has_src, has_act;
    uint32_t src_act, act;
};

struct app {
    const char *send_uri;
    struct wl_display *display; struct wl_registry *registry;
    struct wl_compositor *compositor; struct wl_shm *shm; struct xdg_wm_base *wm_base;
    struct wl_seat *seat; struct wl_pointer *pointer;
    struct wl_data_device_manager *ddm; struct wl_data_device *data_device; struct wl_data_source *data_source;
    struct wl_surface *surface; struct xdg_surface *xdg_surface; struct xdg_toplevel *xdg_toplevel;
    struct wl_buffer *buffer;
    struct offer pending, dnd;
    uint32_t ddm_ver, dnd_serial;
    int w, h, buf_w, buf_h, exit_code;
    bool mapped, ready, drag_started, buf_busy, done;
};

static void buf_release(void *d, struct wl_buffer *b) {
    struct app *a = d;
    if (b != a->buffer) wl_buffer_destroy(b); else a->buf_busy = false;
}
static const struct wl_buffer_listener buf_listener = { .release = buf_release };

static bool render_surface(struct app *a, int w, int h) {
    if (!a->buffer || a->buf_w != w || a->buf_h != h) {
        size_t sz = (size_t)w * (size_t)h * 4;
        int fd = memfd_create("derpbird-drop-target", MFD_CLOEXEC);
        if (fd < 0) return false;
        while (ftruncate(fd, (off_t)sz) < 0) if (errno != EINTR) { close(fd); return false; }
        uint32_t *px = mmap(NULL, sz, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
        if (px == MAP_FAILED) { close(fd); return false; }
        for (size_t i = 0; i < (size_t)w * (size_t)h; i++) px[i] = SOLID_XRGB;
        munmap(px, sz);
        struct wl_shm_pool *pool = wl_shm_create_pool(a->shm, fd, (int32_t)sz);
        close(fd);
        if (!pool) return false;
        struct wl_buffer *b = wl_shm_pool_create_buffer(pool, 0, w, h, w * 4, WL_SHM_FORMAT_XRGB8888);
        wl_shm_pool_destroy(pool);
        if (!b) return false;
        if (a->buffer && !a->buf_busy) wl_buffer_destroy(a->buffer);
        wl_buffer_add_listener(b, &buf_listener, a);
        a->buffer = b; a->buf_w = w; a->buf_h = h;
    }
    a->buf_busy = true;
    wl_surface_attach(a->surface, a->buffer, 0, 0);
    wl_surface_damage(a->surface, 0, 0, w, h);
    wl_surface_commit(a->surface);
    return true;
}

/* --- Receiver (wl_data_offer / wl_data_device) --- */

static void clear_offer(struct offer *o) { if (o->wl) wl_data_offer_destroy(o->wl); *o = (struct offer){0}; }
static struct offer *match_offer(struct app *a, struct wl_data_offer *wl) {
    return !wl ? NULL : (a->dnd.wl == wl ? &a->dnd : (a->pending.wl == wl ? &a->pending : NULL));
}
static bool allows_copy(const struct offer *o) {
    return o->wl && o->has_uri && (!o->has_src || (o->src_act & DND_COPY));
}
static void negotiate(struct app *a) {
    // Keep the offer alive until leave when the drag starts inside our own window.
    if (a->send_uri) return;
    if (!a->dnd.wl) return;
    bool ok = allows_copy(&a->dnd);
    wl_data_offer_set_actions(a->dnd.wl, ok ? DND_COPY : DND_NONE, ok ? DND_COPY : DND_NONE);
    wl_data_offer_accept(a->dnd.wl, a->dnd_serial, ok ? "text/uri-list" : NULL);
}

static void offer_mime(void *d, struct wl_data_offer *wl, const char *mime) {
    struct app *a = d; struct offer *o = match_offer(a, wl);
    if (o && mime && !strcmp(mime, "text/uri-list")) { o->has_uri = true; if (o == &a->dnd) negotiate(a); }
}
static void offer_src_act(void *d, struct wl_data_offer *wl, uint32_t act) {
    struct app *a = d; struct offer *o = match_offer(a, wl);
    if (o) { o->has_src = true; o->src_act = act; if (o == &a->dnd) negotiate(a); }
}
static void offer_act(void *d, struct wl_data_offer *wl, uint32_t act) {
    struct offer *o = match_offer(d, wl);
    if (o) { o->has_act = true; o->act = act; }
}
static const struct wl_data_offer_listener offer_listener = {
    .offer = offer_mime, .source_actions = offer_src_act, .action = offer_act,
};

static void dd_offer(void *d, struct wl_data_device *dev, struct wl_data_offer *id) {
    (void)dev; struct app *a = d;
    if (!id) return;
    clear_offer(&a->pending);
    a->pending.wl = id;
    wl_data_offer_add_listener(id, &offer_listener, a);
}
static void dd_enter(void *d, struct wl_data_device *dev, uint32_t serial,
                     struct wl_surface *sf, wl_fixed_t x, wl_fixed_t y, struct wl_data_offer *id) {
    (void)dev; (void)x; (void)y; struct app *a = d;
    struct offer next = {0};
    if (id && a->pending.wl == id) { next = a->pending; a->pending = (struct offer){0}; }
    else if (id && a->dnd.wl == id) { next = a->dnd; a->dnd = (struct offer){0}; }
    clear_offer(&a->dnd);
    if (!next.wl || sf != a->surface) {
        if (next.wl) wl_data_offer_destroy(next.wl); else if (id) wl_data_offer_destroy(id);
        return;
    }
    a->dnd = next; a->dnd_serial = serial; negotiate(a);
}
static void dd_leave(void *d, struct wl_data_device *dev) { (void)dev; clear_offer(&((struct app *)d)->dnd); }
static void dd_motion(void *d, struct wl_data_device *dev, uint32_t t, wl_fixed_t x, wl_fixed_t y) { (void)dev; (void)t; (void)x; (void)y; negotiate(d); }

static void dd_drop(void *d, struct wl_data_device *dev) {
    (void)dev;
    struct app *a = d;
    if (!a->dnd.wl) return;
    if (!allows_copy(&a->dnd) || (a->dnd.has_act && a->dnd.act != DND_COPY)) { clear_offer(&a->dnd); return; }
    int fds[2];
    if (pipe2(fds, O_CLOEXEC) < 0) { clear_offer(&a->dnd); a->done = true; return; }
    wl_data_offer_receive(a->dnd.wl, "text/uri-list", fds[1]);
    close(fds[1]);
    wl_display_flush(a->display);

    static char buf[65536];
    size_t len = 0;
    bool ok = true;
    while (len + 1 < sizeof(buf)) {
        struct pollfd pfd = { .fd = fds[0], .events = POLLIN };
        int pr = poll(&pfd, 1, 5000);
        if (pr < 0 && errno == EINTR) continue;
        if (pr <= 0) { ok = false; break; }
        ssize_t n = read(fds[0], buf + len, sizeof(buf) - len - 1);
        if (n < 0 && errno == EINTR) continue;
        if (n < 0) { ok = false; break; }
        if (n == 0) break;
        len += (size_t)n;
    }
    close(fds[0]);
    buf[len] = '\0';
    wl_data_offer_finish(a->dnd.wl);
    clear_offer(&a->dnd);
    wl_display_flush(a->display);

    a->done = true;
    if (!ok) return;
    for (char *p = buf; *p; ) {
        char *line = p;
        while (*p && *p != '\r' && *p != '\n') p++;
        char *end = p;
        if (*p == '\r') p++;
        if (*p == '\n') p++;
        *end = '\0';
        if (line != end && line[0] != '#') { printf("%s\n", line); fflush(stdout); a->exit_code = 0; return; }
    }
}

static void dd_selection(void *d, struct wl_data_device *dev, struct wl_data_offer *id) {
    (void)dev; if (!id) return;
    struct offer *o = match_offer(d, id);
    if (o) clear_offer(o); else wl_data_offer_destroy(id);
}
static const struct wl_data_device_listener dd_listener = {
    .data_offer = dd_offer, .enter = dd_enter, .leave = dd_leave,
    .motion = dd_motion, .drop = dd_drop, .selection = dd_selection,
};

/* --- Sender (--send <uri>: wl_data_source / wl_pointer) --- */

static void ds_target(void *d, struct wl_data_source *s, const char *m) { (void)d; (void)s; (void)m; }
static void ds_drop(void *d, struct wl_data_source *s) { (void)d; (void)s; }
static void ds_action(void *d, struct wl_data_source *s, uint32_t act) { (void)d; (void)s; (void)act; }

static void ds_send(void *d, struct wl_data_source *s, const char *mime, int32_t fd) {
    (void)s;
    struct app *a = d;
    int fl = fcntl(fd, F_GETFL, 0);
    if (fl >= 0) fcntl(fd, F_SETFL, fl | O_NONBLOCK);
    if (mime && !strcmp(mime, "text/uri-list") && a->send_uri) {
        char buf[4096];
        int total = snprintf(buf, sizeof(buf), "%s\r\n", a->send_uri);
        if (total > 0 && (size_t)total < sizeof(buf)) {
            for (size_t off = 0; off < (size_t)total; ) {
                ssize_t n = write(fd, buf + off, (size_t)total - off);
                if (n < 0 && errno == EINTR) continue;
                if (n <= 0) break;
                off += (size_t)n;
            }
        }
    }
    close(fd);
}

static void ds_end(struct app *a, struct wl_data_source *s, int code) {
    if (a->data_source == s) a->data_source = NULL;
    wl_data_source_destroy(s);
    if (!a->done) { a->done = true; a->exit_code = code; }
}
static void ds_cancelled(void *d, struct wl_data_source *s) { ds_end(d, s, 1); }
static void ds_finished(void *d, struct wl_data_source *s) { ds_end(d, s, 0); }
static const struct wl_data_source_listener ds_listener = {
    .target = ds_target, .send = ds_send, .cancelled = ds_cancelled,
    .dnd_drop_performed = ds_drop, .dnd_finished = ds_finished, .action = ds_action,
};

static void ptr_enter(void *d, struct wl_pointer *p, uint32_t s, struct wl_surface *sf, wl_fixed_t x, wl_fixed_t y) { (void)d; (void)p; (void)s; (void)sf; (void)x; (void)y; }
static void ptr_leave(void *d, struct wl_pointer *p, uint32_t s, struct wl_surface *sf) { (void)d; (void)p; (void)s; (void)sf; }
static void ptr_motion(void *d, struct wl_pointer *p, uint32_t t, wl_fixed_t x, wl_fixed_t y) { (void)d; (void)p; (void)t; (void)x; (void)y; }
static void ptr_axis(void *d, struct wl_pointer *p, uint32_t t, uint32_t a, wl_fixed_t v) { (void)d; (void)p; (void)t; (void)a; (void)v; }

static void ptr_button(void *d, struct wl_pointer *p, uint32_t serial, uint32_t t, uint32_t btn, uint32_t state) {
    (void)p; (void)t;
    struct app *a = d;
    if (!a->send_uri || a->drag_started || btn != BTN_LEFT || state != WL_POINTER_BUTTON_STATE_PRESSED) return;
    a->drag_started = true;
    a->data_source = wl_data_device_manager_create_data_source(a->ddm);
    if (!a->data_source) { a->done = true; return; }
    wl_data_source_add_listener(a->data_source, &ds_listener, a);
    wl_data_source_offer(a->data_source, "text/uri-list");
    wl_data_source_set_actions(a->data_source, DND_COPY);
    wl_data_device_start_drag(a->data_device, a->data_source, a->surface, NULL, serial);
    wl_display_flush(a->display);
}
static const struct wl_pointer_listener ptr_listener = {
    .enter = ptr_enter, .leave = ptr_leave, .motion = ptr_motion, .button = ptr_button, .axis = ptr_axis,
};

static void seat_caps(void *d, struct wl_seat *seat, uint32_t caps) {
    struct app *a = d;
    if ((caps & WL_SEAT_CAPABILITY_POINTER) && !a->pointer) {
        a->pointer = wl_seat_get_pointer(seat);
        wl_pointer_add_listener(a->pointer, &ptr_listener, a);
    } else if (!(caps & WL_SEAT_CAPABILITY_POINTER) && a->pointer) {
        wl_pointer_destroy(a->pointer); a->pointer = NULL;
    }
}
static void seat_name(void *d, struct wl_seat *s, const char *n) { (void)d; (void)s; (void)n; }
static const struct wl_seat_listener seat_listener = { .capabilities = seat_caps, .name = seat_name };

/* --- xdg-shell, registry, main --- */

static void wm_ping(void *d, struct xdg_wm_base *wm, uint32_t s) { (void)d; xdg_wm_base_pong(wm, s); }
static const struct xdg_wm_base_listener wm_listener = { .ping = wm_ping };
static void xs_cfg(void *d, struct xdg_surface *xs, uint32_t s) {
    struct app *a = d;
    xdg_surface_ack_configure(xs, s);
    if (!render_surface(a, a->w, a->h)) { a->done = true; a->exit_code = 1; return; }
    a->mapped = true;
}
static const struct xdg_surface_listener xs_listener = { .configure = xs_cfg };
static void tl_cfg(void *d, struct xdg_toplevel *tl, int32_t w, int32_t h, struct wl_array *st) {
    (void)tl; (void)st;
    struct app *a = d;
    if (w > 0) a->w = w;
    if (h > 0) a->h = h;
}
static void tl_close(void *d, struct xdg_toplevel *tl) {
    (void)tl; struct app *a = d; if (!a->done) { a->done = true; a->exit_code = 1; }
}
static const struct xdg_toplevel_listener tl_listener = { .configure = tl_cfg, .close = tl_close };

static void reg_global(void *d, struct wl_registry *r, uint32_t n, const char *i, uint32_t v) {
    struct app *a = d;
    if (!strcmp(i, wl_compositor_interface.name) && !a->compositor)
        a->compositor = wl_registry_bind(r, n, &wl_compositor_interface, v < 4 ? v : 4);
    else if (!strcmp(i, wl_shm_interface.name) && !a->shm)
        a->shm = wl_registry_bind(r, n, &wl_shm_interface, 1);
    else if (!strcmp(i, xdg_wm_base_interface.name) && !a->wm_base) {
        a->wm_base = wl_registry_bind(r, n, &xdg_wm_base_interface, 1);
        xdg_wm_base_add_listener(a->wm_base, &wm_listener, a);
    } else if (!strcmp(i, wl_seat_interface.name) && !a->seat) {
        a->seat = wl_registry_bind(r, n, &wl_seat_interface, 1);
        if (a->send_uri) wl_seat_add_listener(a->seat, &seat_listener, a);
    } else if (!strcmp(i, wl_data_device_manager_interface.name) && !a->ddm) {
        a->ddm_ver = v < 3 ? v : 3;
        a->ddm = wl_registry_bind(r, n, &wl_data_device_manager_interface, a->ddm_ver);
    }
}
static void reg_remove(void *d, struct wl_registry *r, uint32_t n) { (void)d; (void)r; (void)n; }
static const struct wl_registry_listener reg_listener = { .global = reg_global, .global_remove = reg_remove };

#define DESTROY(p, fn) do { if (p) fn(p); } while (0)
static void cleanup(struct app *a) {
    clear_offer(&a->pending); clear_offer(&a->dnd);
    DESTROY(a->data_source, wl_data_source_destroy); DESTROY(a->buffer, wl_buffer_destroy);
    DESTROY(a->data_device, wl_data_device_release); DESTROY(a->pointer, wl_pointer_destroy);
    DESTROY(a->xdg_toplevel, xdg_toplevel_destroy); DESTROY(a->xdg_surface, xdg_surface_destroy);
    DESTROY(a->surface, wl_surface_destroy); DESTROY(a->ddm, wl_data_device_manager_destroy);
    DESTROY(a->seat, wl_seat_destroy); DESTROY(a->wm_base, xdg_wm_base_destroy);
    DESTROY(a->shm, wl_shm_destroy); DESTROY(a->compositor, wl_compositor_destroy);
    DESTROY(a->registry, wl_registry_destroy); DESTROY(a->display, wl_display_disconnect);
}

int main(int argc, char **argv) {
    signal(SIGPIPE, SIG_IGN);
    struct app a = { .w = DEFAULT_W, .h = DEFAULT_H, .exit_code = 1 };
    if (argc == 3 && !strcmp(argv[1], "--send") && argv[2][0]) a.send_uri = argv[2];
    else if (argc != 1) { fprintf(stderr, "usage: %s [--send <uri>]\n", argv[0]); return 2; }

    if (!(a.display = wl_display_connect(NULL))) { fprintf(stderr, "wl_display_connect failed\n"); return 1; }
    a.registry = wl_display_get_registry(a.display);
    wl_registry_add_listener(a.registry, &reg_listener, &a);
    if (wl_display_roundtrip(a.display) < 0 || !a.compositor || !a.shm || !a.wm_base ||
        !a.seat || !a.ddm || a.ddm_ver < 3 || (a.send_uri && wl_display_roundtrip(a.display) < 0)) {
        fprintf(stderr, "missing required Wayland globals\n");
        cleanup(&a); return 1;
    }

    a.data_device = wl_data_device_manager_get_data_device(a.ddm, a.seat);
    wl_data_device_add_listener(a.data_device, &dd_listener, &a);
    a.surface = wl_compositor_create_surface(a.compositor);
    a.xdg_surface = xdg_wm_base_get_xdg_surface(a.wm_base, a.surface);
    xdg_surface_add_listener(a.xdg_surface, &xs_listener, &a);
    a.xdg_toplevel = xdg_surface_get_toplevel(a.xdg_surface);
    xdg_toplevel_add_listener(a.xdg_toplevel, &tl_listener, &a);
    xdg_toplevel_set_app_id(a.xdg_toplevel, "derpbird-drop-target");
    xdg_toplevel_set_title(a.xdg_toplevel, "derpbird-drop-target");
    wl_surface_commit(a.surface);

    while (!a.done) {
        if (a.mapped && !a.ready) {
            if (wl_display_roundtrip(a.display) < 0) { a.exit_code = 1; break; }
            printf("READY\n"); fflush(stdout);
            a.ready = true;
            if (a.done) break;
        }
        if (wl_display_dispatch(a.display) < 0) { a.exit_code = 1; break; }
    }
    if (a.done && a.exit_code == 0) wl_display_roundtrip(a.display);
    int code = a.exit_code; cleanup(&a); return code;
}
