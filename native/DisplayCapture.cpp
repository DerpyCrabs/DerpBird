// One short-lived process per display track source. Only fd 3 is passed to the renderer.
#include <glib-unix.h>
#include <gst/app/gstappsink.h>
#include <gst/video/video.h>
#include <libportal/portal.h>
#include <sys/socket.h>
#include <unistd.h>

static constexpr int channel = 3;
static GMainLoop* loop;
static XdpSession* session;
static GstElement* pipeline;
static guint32 source_type;

static bool send_all(void const* data, size_t remaining)
{
    auto* bytes = static_cast<guint8 const*>(data);
    while (remaining) {
        auto count = send(channel, bytes, remaining, MSG_NOSIGNAL);
        if (count < 0 && errno == EINTR)
            continue;
        if (count <= 0)
            return false;
        remaining -= count;
        bytes += count;
    }
    return true;
}

static GstFlowReturn sample_ready(GstAppSink* sink, gpointer)
{
    g_autoptr(GstSample) sample = gst_app_sink_pull_sample(sink);
    GstVideoInfo info;
    GstVideoFrame frame;
    if (!sample || !gst_video_info_from_caps(&info, gst_sample_get_caps(sample))
        || !gst_video_frame_map(&frame, &info, gst_sample_get_buffer(sample), GST_MAP_READ))
        return GST_FLOW_ERROR;
    guint32 header[] { static_cast<guint32>(info.width), static_cast<guint32>(info.height), source_type };
    bool ok = send_all(header, sizeof(header));
    for (int i = 0; ok && i < 3; ++i) {
        auto* data = GST_VIDEO_FRAME_COMP_DATA(&frame, i);
        auto stride = GST_VIDEO_FRAME_COMP_STRIDE(&frame, i);
        auto width = GST_VIDEO_FRAME_COMP_WIDTH(&frame, i);
        auto height = GST_VIDEO_FRAME_COMP_HEIGHT(&frame, i);
        if (stride == width)
            ok = send_all(data, static_cast<size_t>(width) * height);
        else
            for (int y = 0; ok && y < height; ++y)
                ok = send_all(data + y * stride, width);
    }
    static bool notified = false;
    if (ok && !notified) {
        notified = true;
        if (write(STDOUT_FILENO, "ready", 5) != 5)
            ok = false;
    }
    gst_video_frame_unmap(&frame);
    return ok ? GST_FLOW_OK : GST_FLOW_EOS;
}

static gboolean bus_event(GstBus*, GstMessage* message, gpointer)
{
    if (GST_MESSAGE_TYPE(message) == GST_MESSAGE_ERROR || GST_MESSAGE_TYPE(message) == GST_MESSAGE_EOS) {
        if (GST_MESSAGE_TYPE(message) == GST_MESSAGE_ERROR) {
            g_autoptr(GError) error = nullptr;
            gst_message_parse_error(message, &error, nullptr);
            g_warning("Display capture: %s", error->message);
        }
        g_main_loop_quit(loop);
        return G_SOURCE_REMOVE;
    }
    return G_SOURCE_CONTINUE;
}

static void started(GObject*, GAsyncResult* result, gpointer)
{
    g_autoptr(GError) error = nullptr;
    if (!xdp_session_start_finish(session, result, &error)) {
        g_main_loop_quit(loop);
        return;
    }
    auto* streams = xdp_session_get_streams(session);
    if (!streams || g_variant_n_children(streams) != 1)
        return g_main_loop_quit(loop);
    guint32 node;
    g_autoptr(GVariant) properties = nullptr;
    g_variant_get_child(streams, 0, "(u@a{sv})", &node, &properties);
    g_variant_lookup(properties, "source_type", "u", &source_type);
    int fd = xdp_session_open_pipewire_remote(session);
    if (fd < 0)
        return g_main_loop_quit(loop);
    // Drop old frames before conversion if the renderer can't keep up.
    g_autofree char* desc = g_strdup_printf("pipewiresrc fd=%d path=%u do-timestamp=true ! "
        "queue max-size-buffers=1 leaky=downstream ! videoconvert ! video/x-raw,format=I420 ! "
        "appsink name=frames emit-signals=true sync=false max-buffers=1", fd, node);
    pipeline = gst_parse_launch(desc, &error);
    if (error || !pipeline) {
        g_warning("Display pipeline: %s", error ? error->message : "unavailable");
        return g_main_loop_quit(loop);
    }
    g_autoptr(GstElement) sink = gst_bin_get_by_name(GST_BIN(pipeline), "frames");
    g_signal_connect(sink, "new-sample", G_CALLBACK(sample_ready), nullptr);
    g_autoptr(GstBus) bus = gst_element_get_bus(pipeline);
    gst_bus_add_watch(bus, bus_event, nullptr);
    if (gst_element_set_state(pipeline, GST_STATE_PLAYING) == GST_STATE_CHANGE_FAILURE)
        g_main_loop_quit(loop);
}

static void created(GObject* portal, GAsyncResult* result, gpointer)
{
    g_autoptr(GError) error = nullptr;
    session = xdp_portal_create_screencast_session_finish(XDP_PORTAL(portal), result, &error);
    if (!session) {
        g_warning("ScreenCast: %s", error->message);
        return g_main_loop_quit(loop);
    }
    g_signal_connect_swapped(session, "closed", G_CALLBACK(g_main_loop_quit), loop);
    xdp_session_start(session, nullptr, nullptr, started, nullptr);
}

int main()
{
    g_unix_fd_add(STDIN_FILENO, GIOCondition(G_IO_IN | G_IO_HUP | G_IO_ERR), [](int, GIOCondition, gpointer) -> gboolean {
        g_main_loop_quit(loop);
        return G_SOURCE_REMOVE;
    }, nullptr);
    gst_init(nullptr, nullptr);
    loop = g_main_loop_new(nullptr, false);
    g_unix_fd_add(channel, GIOCondition(G_IO_IN | G_IO_HUP | G_IO_ERR), [](int, GIOCondition, gpointer) -> gboolean {
        g_main_loop_quit(loop);
        return G_SOURCE_REMOVE;
    }, nullptr);
    g_autoptr(XdpPortal) portal = xdp_portal_new();
    xdp_portal_create_screencast_session(portal, XdpOutputType(XDP_OUTPUT_MONITOR | XDP_OUTPUT_WINDOW),
        XDP_SCREENCAST_FLAG_NONE, XDP_CURSOR_MODE_EMBEDDED, XDP_PERSIST_MODE_NONE, nullptr, nullptr, created, nullptr);
    g_main_loop_run(loop);
    shutdown(channel, SHUT_RDWR);
    if (pipeline) {
        gst_element_set_state(pipeline, GST_STATE_NULL);
        gst_object_unref(pipeline);
    }
    if (session) {
        xdp_session_close(session);
        g_object_unref(session);
    }
    g_main_loop_unref(loop);
}
