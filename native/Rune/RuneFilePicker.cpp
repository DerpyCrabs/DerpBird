/*
 * Copyright (c) 2026-present, the Ladybird developers.
 *
 * SPDX-License-Identifier: BSD-2-Clause
 */

#include "RuneFilePicker.h"

#include <AK/Debug.h>
#include <AK/Format.h>
#include <AK/HashMap.h>
#include <AK/LexicalPath.h>
#include <AK/ScopeGuard.h>
#include <AK/StringView.h>
#include <AK/Time.h>
#include <LibCore/EventLoop.h>
#include <LibCore/StandardPaths.h>
#include <LibFileSystem/FileSystem.h>
#include <LibWebView/Utilities.h>
#include <gio/gio.h>
#include <glib.h>
#include <libportal/portal.h>

namespace Ladybird {

namespace {

constexpr u32 PORTAL_FILTER_RULE_GLOB = 0u;
constexpr u32 PORTAL_FILTER_RULE_MIME = 1u;

struct PendingEntry {
    GCancellable* cancellable { nullptr };
    u64 view_id { 0 };
    bool is_open { false };
    bool* cancelled_by_owner { nullptr };
};

struct PortalRequest {
    AK_ALLOC_WITH_KMALLOC;

    WeakPtr<RuneFilePicker> picker;
    u64 token { 0 };
    u64 target_id { 0 };
    bool allow_multiple { false };
    bool installing { false };
    bool cancelled_by_owner { false };
    Function<void(Optional<ByteString>)> path_callback {};
};

static bool is_valid_utf8(ByteString const& value)
{
    return g_utf8_validate(value.characters(), static_cast<gssize>(value.length()), nullptr) != FALSE;
}

static Optional<ByteString> utf16_to_valid_utf8(Utf16String const& value)
{
    auto utf8 = value.utf16_view().to_byte_string(AllowLonelySurrogates::No);
    if (utf8.is_error())
        return {};
    auto result = utf8.release_value();
    if (result.is_empty() || !is_valid_utf8(result))
        return {};
    return result;
}

static void add_portal_filter(GVariantBuilder& filters_builder, char const* name, u32 rule_type, char const* pattern)
{
    GVariantBuilder rules_builder;
    g_variant_builder_init(&rules_builder, G_VARIANT_TYPE("a(us)"));
    g_variant_builder_add(&rules_builder, "(us)", rule_type, pattern);
    g_variant_builder_add(&filters_builder, "(sa(us))", name, &rules_builder);
}

static GVariant* build_portal_filters(Web::HTML::FileFilter const& accepted_file_types)
{
    struct FilterSpec {
        ByteString label;
        u32 rule_type { PORTAL_FILTER_RULE_GLOB };
        ByteString pattern;
    };

    Vector<FilterSpec> specs;
    for (auto const& filter : accepted_file_types.filters) {
        filter.visit(
            [&](Web::HTML::FileFilter::FileType type) {
                switch (type) {
                case Web::HTML::FileFilter::FileType::Audio:
                    specs.append({ "Audio files", PORTAL_FILTER_RULE_MIME, "audio/*" });
                    break;
                case Web::HTML::FileFilter::FileType::Image:
                    specs.append({ "Image files", PORTAL_FILTER_RULE_MIME, "image/*" });
                    break;
                case Web::HTML::FileFilter::FileType::Video:
                    specs.append({ "Video files", PORTAL_FILTER_RULE_MIME, "video/*" });
                    break;
                }
            },
            [&](Web::HTML::FileFilter::MimeType const& mime_filter) {
                auto mime = utf16_to_valid_utf8(mime_filter.value);
                if (!mime.has_value())
                    return;
                ByteString label = *mime;
                if (gchar* description = g_content_type_get_description(mime->characters())) {
                    if (description[0] != '\0' && g_utf8_validate(description, -1, nullptr))
                        label = ByteString(description);
                    g_free(description);
                }
                specs.append({ move(label), PORTAL_FILTER_RULE_MIME, move(*mime) });
            },
            [&](Web::HTML::FileFilter::Extension const& ext_filter) {
                auto ext = utf16_to_valid_utf8(ext_filter.value);
                if (!ext.has_value())
                    return;
                auto view = ext->view();
                while (view.starts_with('.'))
                    view = view.substring_view(1);
                if (view.is_empty())
                    return;
                auto pattern = ByteString::formatted("*.{}", view);
                specs.append({ pattern, PORTAL_FILTER_RULE_GLOB, pattern });
            });
    }

    if (specs.is_empty())
        return nullptr;

    GVariantBuilder filters_builder;
    g_variant_builder_init(&filters_builder, G_VARIANT_TYPE("a(sa(us))"));

    // Match Qt UI filter ordering: prepend "All files" when multiple specific filters exist,
    // otherwise append it after the single specific filter.
    if (specs.size() > 1)
        add_portal_filter(filters_builder, "All files", PORTAL_FILTER_RULE_GLOB, "*");

    for (auto const& spec : specs)
        add_portal_filter(filters_builder, spec.label.characters(), spec.rule_type, spec.pattern.characters());

    if (specs.size() == 1)
        add_portal_filter(filters_builder, "All files", PORTAL_FILTER_RULE_GLOB, "*");

    return g_variant_ref_sink(g_variant_builder_end(&filters_builder));
}

static Vector<ByteString> extract_local_paths(GVariant* result)
{
    Vector<ByteString> paths;
    if (!result)
        return paths;

    GVariant* uris_variant = g_variant_lookup_value(result, "uris", G_VARIANT_TYPE_STRING_ARRAY);
    if (!uris_variant)
        return paths;
    ScopeGuard unref_uris = [&] { g_variant_unref(uris_variant); };

    gsize count = 0;
    char const** uris = g_variant_get_strv(uris_variant, &count);
    if (!uris)
        return paths;
    ScopeGuard free_uris = [&] { g_free(uris); };

    for (gsize i = 0; i < count; ++i) {
        if (!uris[i] || uris[i][0] == '\0')
            continue;
        GError* uri_error = nullptr;
        gchar* filename = g_filename_from_uri(uris[i], nullptr, &uri_error);
        if (!filename) {
            if (uri_error) {
                warnln("RuneFilePicker: failed to convert portal URI '{}': {}", uris[i], uri_error->message);
                g_error_free(uri_error);
            }
            continue;
        }
        paths.append(ByteString(filename));
        g_free(filename);
    }

    return paths;
}

static Core::NotificationType notification_type_from_glib_events(gushort events)
{
    auto type = Core::NotificationType::None;
    if (events & G_IO_IN)
        type |= Core::NotificationType::Read;
    if (events & G_IO_OUT)
        type |= Core::NotificationType::Write;
    if (events & G_IO_HUP)
        type |= Core::NotificationType::HangUp;
    if (events & G_IO_ERR)
        type |= Core::NotificationType::Error;
    return type;
}

} // namespace

struct RuneFilePicker::GlibState {
    AK_ALLOC_WITH_KMALLOC;

    GMainContext* context { nullptr };
    XdpPortal* portal { nullptr };
    bool prepared { false };
    gint max_priority { 0 };
    Vector<GPollFD> poll_fds;
    HashMap<u64, PendingEntry> pending_requests;
};

RuneFilePicker::RuneFilePicker(HubServerEndpoint::Proxy& hub)
    : m_hub(hub)
    , m_glib(make<GlibState>())
{
    m_glib_timer->set_single_shot(true);
    m_glib_timer->on_timeout = [this] {
        schedule_glib_pump();
    };
}

RuneFilePicker::~RuneFilePicker()
{
    if (m_glib) {
        for (auto& [token, entry] : m_glib->pending_requests) {
            (void)token;
            if (entry.cancelled_by_owner)
                *entry.cancelled_by_owner = true;
            if (entry.cancellable) {
                g_cancellable_cancel(entry.cancellable);
                g_object_unref(entry.cancellable);
            }
        }
        m_glib->pending_requests.clear();
    }

    disarm_glib_sources();

    if (m_glib) {
        if (m_glib->portal) {
            g_object_unref(m_glib->portal);
            m_glib->portal = nullptr;
        }
        if (m_glib->context) {
            g_main_context_unref(m_glib->context);
            m_glib->context = nullptr;
        }
    }
}

bool RuneFilePicker::ensure_portal()
{
    if (!m_glib)
        return false;
    if (m_glib->portal)
        return true;

    if (!m_glib->context)
        m_glib->context = g_main_context_new();

    g_main_context_push_thread_default(m_glib->context);
    ScopeGuard pop_context = [ctx = m_glib->context] { g_main_context_pop_thread_default(ctx); };

    GError* error = nullptr;
    m_glib->portal = xdp_portal_initable_new(&error);
    if (!m_glib->portal) {
        warnln("RuneFilePicker: failed to initialize xdg-desktop-portal: {}", error ? error->message : "unknown error");
        if (error)
            g_error_free(error);
        return false;
    }

    return true;
}

void RuneFilePicker::schedule_glib_pump()
{
    if (m_pump_scheduled)
        return;
    m_pump_scheduled = true;
    Core::EventLoop::current().deferred_invoke([weak = make_weak_ptr()] {
        if (auto* self = weak.ptr()) {
            self->m_pump_scheduled = false;
            self->pump_glib();
        }
    });
}

void RuneFilePicker::disarm_glib_sources()
{
    m_glib_notifiers.clear();
    m_glib_timer->stop();

    if (!m_glib || !m_glib->context || !m_glib->prepared)
        return;

    for (auto& poll_fd : m_glib->poll_fds)
        poll_fd.revents = 0;

    g_main_context_check(m_glib->context, m_glib->max_priority, m_glib->poll_fds.data(), static_cast<gint>(m_glib->poll_fds.size()));
    m_glib->prepared = false;
    g_main_context_release(m_glib->context);
}

void RuneFilePicker::arm_glib_sources()
{
    if (m_pumping_glib || !m_glib || !m_glib->context || m_glib->prepared)
        return;
    if (m_glib->pending_requests.is_empty())
        return;

    if (!g_main_context_acquire(m_glib->context)) {
        schedule_glib_pump();
        return;
    }

    gint max_priority = 0;
    gboolean ready_now = g_main_context_prepare(m_glib->context, &max_priority);
    m_glib->max_priority = max_priority;

    gint timeout_ms = -1;
    if (m_glib->poll_fds.is_empty())
        m_glib->poll_fds.resize(8);

    for (;;) {
        gint needed = g_main_context_query(
            m_glib->context,
            max_priority,
            &timeout_ms,
            m_glib->poll_fds.data(),
            static_cast<gint>(m_glib->poll_fds.size()));
        if (needed <= static_cast<gint>(m_glib->poll_fds.size())) {
            m_glib->poll_fds.resize(static_cast<size_t>(needed));
            break;
        }
        m_glib->poll_fds.resize(static_cast<size_t>(needed));
    }

    m_glib->prepared = true;

    if (ready_now || timeout_ms == 0) {
        schedule_glib_pump();
        return;
    }

    for (auto const& poll_fd : m_glib->poll_fds) {
        auto type = notification_type_from_glib_events(poll_fd.events);
        if (poll_fd.fd < 0 || type == Core::NotificationType::None)
            continue;
        auto notifier = Core::Notifier::construct(poll_fd.fd, type);
        notifier->on_activation = [weak = make_weak_ptr(), raw = notifier.ptr()] {
            raw->set_enabled(false);
            if (auto* self = weak.ptr())
                self->schedule_glib_pump();
        };
        m_glib_notifiers.append(move(notifier));
    }

    if (timeout_ms > 0)
        m_glib_timer->restart(AK::Duration::from_milliseconds(timeout_ms));
}

void RuneFilePicker::pump_glib()
{
    if (m_pumping_glib || !m_glib || !m_glib->context)
        return;

    auto weak = make_weak_ptr();
    GMainContext* context = g_main_context_ref(m_glib->context);
    ScopeGuard unref_context = [context] { g_main_context_unref(context); };

    m_pumping_glib = true;
    ScopeGuard finish_pump = [weak] {
        if (auto* self = weak.ptr()) {
            self->m_pumping_glib = false;
            self->arm_glib_sources();
        }
    };

    g_main_context_push_thread_default(context);
    ScopeGuard pop_context = [context] { g_main_context_pop_thread_default(context); };

    m_glib_notifiers.clear();
    m_glib_timer->stop();

    if (m_glib->prepared) {
        for (auto& poll_fd : m_glib->poll_fds)
            poll_fd.revents = 0;

        if (!m_glib->poll_fds.is_empty())
            g_poll(m_glib->poll_fds.data(), static_cast<guint>(m_glib->poll_fds.size()), 0);

        gboolean ready = g_main_context_check(
            context,
            m_glib->max_priority,
            m_glib->poll_fds.data(),
            static_cast<gint>(m_glib->poll_fds.size()));
        m_glib->prepared = false;

        if (ready)
            g_main_context_dispatch(context);

        g_main_context_release(context);
    }

    while (weak && g_main_context_iteration(context, FALSE)) { }
}

void RuneFilePicker::cancel_view(u64 view_id)
{
    if (!m_glib)
        return;

    Vector<u64> tokens_to_cancel;
    for (auto const& [token, entry] : m_glib->pending_requests) {
        if (entry.is_open && entry.view_id == view_id)
            tokens_to_cancel.append(token);
    }

    if (tokens_to_cancel.is_empty())
        return;

    disarm_glib_sources();

    for (auto token : tokens_to_cancel) {
        auto it = m_glib->pending_requests.find(token);
        if (it == m_glib->pending_requests.end())
            continue;
        auto entry = it->value;
        m_glib->pending_requests.remove(it);
        if (entry.cancelled_by_owner)
            *entry.cancelled_by_owner = true;
        if (entry.cancellable) {
            g_cancellable_cancel(entry.cancellable);
            g_object_unref(entry.cancellable);
        }
    }

    arm_glib_sources();
}

void RuneFilePicker::app_ask_user_for_download_path(u64 request_id, ByteString file, Optional<ByteString> initial_directory)
{
    if (!ensure_portal()) {
        m_hub.async_answer_download_path(request_id, {});
        return;
    }

    auto suggested_path = LexicalPath { file };
    ByteString directory;
    if (initial_directory.has_value() && !initial_directory->is_empty() && FileSystem::is_directory(*initial_directory))
        directory = *initial_directory;
    if (directory.is_empty() && suggested_path.is_absolute() && FileSystem::is_directory(suggested_path.dirname()))
        directory = suggested_path.dirname();
    if (directory.is_empty() && !m_last_download_directory.is_empty() && FileSystem::is_directory(m_last_download_directory))
        directory = m_last_download_directory;
    if (directory.is_empty()) {
        auto downloads = Core::StandardPaths::downloads_directory();
        if (FileSystem::is_directory(downloads))
            directory = move(downloads);
    }
    if (directory.is_empty()) {
        auto home = Core::StandardPaths::home_directory();
        if (FileSystem::is_directory(home))
            directory = move(home);
    }

    ByteString suggested_name = suggested_path.basename();
    if (!is_valid_utf8(suggested_name))
        suggested_name = {};

    disarm_glib_sources();

    u64 token = m_next_token++;
    auto* request = new PortalRequest {
        .picker = make_weak_ptr(),
        .token = token,
        .target_id = request_id,
        .allow_multiple = false,
        .cancelled_by_owner = false,
    };
    GCancellable* cancellable = g_cancellable_new();
    m_glib->pending_requests.set(token, PendingEntry {
        .cancellable = cancellable,
        .view_id = 0,
        .is_open = false,
        .cancelled_by_owner = &request->cancelled_by_owner,
    });

    g_main_context_push_thread_default(m_glib->context);
    ScopeGuard pop_context = [ctx = m_glib->context] { g_main_context_pop_thread_default(ctx); };

    xdp_portal_save_file(
        m_glib->portal,
        nullptr,
        "Select save location",
        suggested_name.is_empty() ? nullptr : suggested_name.characters(),
        directory.is_empty() ? nullptr : directory.characters(),
        nullptr,
        nullptr,
        nullptr,
        nullptr,
        XDP_SAVE_FILE_FLAG_NONE,
        cancellable,
        [](GObject* source_object, GAsyncResult* async_result, gpointer user_data) {
            auto req = adopt_own(*static_cast<PortalRequest*>(user_data));

            GError* error = nullptr;
            GVariant* result = xdp_portal_save_file_finish(XDP_PORTAL(source_object), async_result, &error);
            ScopeGuard cleanup = [&] {
                if (result)
                    g_variant_unref(result);
                if (error)
                    g_error_free(error);
            };

            auto* self = req->picker.ptr();
            if (!self || !self->m_glib)
                return;

            if (auto it = self->m_glib->pending_requests.find(req->token); it != self->m_glib->pending_requests.end()) {
                if (it->value.cancellable)
                    g_object_unref(it->value.cancellable);
                self->m_glib->pending_requests.remove(it);
            }

            if (req->cancelled_by_owner)
                return;

            Optional<ByteString> selected_path;
            if (result) {
                auto paths = extract_local_paths(result);
                if (!paths.is_empty() && !paths.first().is_empty()) {
                    selected_path = paths.first();
                    self->m_last_download_directory = LexicalPath::dirname(*selected_path);
                }
            } else if (error && !g_error_matches(error, G_IO_ERROR, G_IO_ERROR_CANCELLED)) {
                warnln("RuneFilePicker: save file portal failed: {}", error->message);
            }

            self->m_hub.async_answer_download_path(req->target_id, selected_path);
        },
        request);

    schedule_glib_pump();
}

void RuneFilePicker::view_request_file_picker(u64 view_id, Web::HTML::FileFilter accepted_file_types, Web::HTML::AllowMultipleFiles allow_multiple_files)
{
    open_files(view_id, move(accepted_file_types), allow_multiple_files == Web::HTML::AllowMultipleFiles::Yes, false);
}

void RuneFilePicker::choose_extension_to_install()
{
    Web::HTML::FileFilter types;
    types.add_filter(Web::HTML::FileFilter::Extension { Utf16String::from_utf8("xpi"sv) });
    types.add_filter(Web::HTML::FileFilter::Extension { Utf16String::from_utf8("zip"sv) });
    open_files(0, move(types), false, true);
}

void RuneFilePicker::choose_proxy_import(Function<void(Optional<ByteString>)> callback)
{
    if (!ensure_portal()) {
        if (callback)
            callback({});
        return;
    }

    Web::HTML::FileFilter types;
    types.add_filter(Web::HTML::FileFilter::Extension { Utf16String::from_utf8("bak"sv) });
    types.add_filter(Web::HTML::FileFilter::Extension { Utf16String::from_utf8("json"sv) });

    GVariant* filters = build_portal_filters(types);
    ScopeGuard unref_filters = [&] {
        if (filters)
            g_variant_unref(filters);
    };

    disarm_glib_sources();

    u64 token = m_next_token++;
    auto* request = new PortalRequest {
        .picker = make_weak_ptr(),
        .token = token,
        .target_id = 0,
        .allow_multiple = false,
        .installing = false,
        .cancelled_by_owner = false,
        .path_callback = move(callback),
    };
    GCancellable* cancellable = g_cancellable_new();
    m_glib->pending_requests.set(token, PendingEntry {
        .cancellable = cancellable,
        .view_id = 0,
        .is_open = false,
        .cancelled_by_owner = &request->cancelled_by_owner,
    });

    g_main_context_push_thread_default(m_glib->context);
    ScopeGuard pop_context = [ctx = m_glib->context] { g_main_context_pop_thread_default(ctx); };

    xdp_portal_open_file(
        m_glib->portal,
        nullptr,
        "Import proxy configuration",
        filters,
        nullptr,
        nullptr,
        XDP_OPEN_FILE_FLAG_NONE,
        cancellable,
        [](GObject* source_object, GAsyncResult* async_result, gpointer user_data) {
            auto req = adopt_own(*static_cast<PortalRequest*>(user_data));

            GError* error = nullptr;
            GVariant* result = xdp_portal_open_file_finish(XDP_PORTAL(source_object), async_result, &error);
            ScopeGuard cleanup = [&] {
                if (result)
                    g_variant_unref(result);
                if (error)
                    g_error_free(error);
            };

            auto* self = req->picker.ptr();
            if (!self || !self->m_glib)
                return;

            if (auto it = self->m_glib->pending_requests.find(req->token); it != self->m_glib->pending_requests.end()) {
                if (it->value.cancellable)
                    g_object_unref(it->value.cancellable);
                self->m_glib->pending_requests.remove(it);
            }

            if (req->cancelled_by_owner)
                return;

            Optional<ByteString> selected_path;
            if (result) {
                auto paths = extract_local_paths(result);
                if (!paths.is_empty() && !paths.first().is_empty())
                    selected_path = paths.first();
            } else if (error && !g_error_matches(error, G_IO_ERROR, G_IO_ERROR_CANCELLED)) {
                warnln("RuneFilePicker: proxy import portal failed: {}", error->message);
            }

            if (req->path_callback)
                req->path_callback(move(selected_path));
        },
        request);

    schedule_glib_pump();
}

void RuneFilePicker::choose_proxy_export(Function<void(Optional<ByteString>)> callback)
{
    if (!ensure_portal()) {
        if (callback)
            callback({});
        return;
    }

    ByteString directory;
    if (!m_last_download_directory.is_empty() && FileSystem::is_directory(m_last_download_directory))
        directory = m_last_download_directory;
    if (directory.is_empty()) {
        auto downloads = Core::StandardPaths::downloads_directory();
        if (FileSystem::is_directory(downloads))
            directory = move(downloads);
    }
    if (directory.is_empty()) {
        auto home = Core::StandardPaths::home_directory();
        if (FileSystem::is_directory(home))
            directory = move(home);
    }

    disarm_glib_sources();

    u64 token = m_next_token++;
    auto* request = new PortalRequest {
        .picker = make_weak_ptr(),
        .token = token,
        .target_id = 0,
        .allow_multiple = false,
        .installing = false,
        .cancelled_by_owner = false,
        .path_callback = move(callback),
    };
    GCancellable* cancellable = g_cancellable_new();
    m_glib->pending_requests.set(token, PendingEntry {
        .cancellable = cancellable,
        .view_id = 0,
        .is_open = false,
        .cancelled_by_owner = &request->cancelled_by_owner,
    });

    g_main_context_push_thread_default(m_glib->context);
    ScopeGuard pop_context = [ctx = m_glib->context] { g_main_context_pop_thread_default(ctx); };

    xdp_portal_save_file(
        m_glib->portal,
        nullptr,
        "Export proxy configuration",
        "ZeroOmegaOptions.bak",
        directory.is_empty() ? nullptr : directory.characters(),
        nullptr,
        nullptr,
        nullptr,
        nullptr,
        XDP_SAVE_FILE_FLAG_NONE,
        cancellable,
        [](GObject* source_object, GAsyncResult* async_result, gpointer user_data) {
            auto req = adopt_own(*static_cast<PortalRequest*>(user_data));

            GError* error = nullptr;
            GVariant* result = xdp_portal_save_file_finish(XDP_PORTAL(source_object), async_result, &error);
            ScopeGuard cleanup = [&] {
                if (result)
                    g_variant_unref(result);
                if (error)
                    g_error_free(error);
            };

            auto* self = req->picker.ptr();
            if (!self || !self->m_glib)
                return;

            if (auto it = self->m_glib->pending_requests.find(req->token); it != self->m_glib->pending_requests.end()) {
                if (it->value.cancellable)
                    g_object_unref(it->value.cancellable);
                self->m_glib->pending_requests.remove(it);
            }

            if (req->cancelled_by_owner)
                return;

            Optional<ByteString> selected_path;
            if (result) {
                auto paths = extract_local_paths(result);
                if (!paths.is_empty() && !paths.first().is_empty())
                    selected_path = paths.first();
            } else if (error && !g_error_matches(error, G_IO_ERROR, G_IO_ERROR_CANCELLED)) {
                warnln("RuneFilePicker: proxy export portal failed: {}", error->message);
            }

            if (req->path_callback)
                req->path_callback(move(selected_path));
        },
        request);

    schedule_glib_pump();
}

void RuneFilePicker::open_files(u64 view_id, Web::HTML::FileFilter accepted_file_types, bool allow_multiple, bool installing)
{
    if (!ensure_portal()) {
        if (!installing)
            m_hub.async_view_file_picker_closed(view_id, {});
        return;
    }
    XdpOpenFileFlags flags = allow_multiple ? XDP_OPEN_FILE_FLAG_MULTIPLE : XDP_OPEN_FILE_FLAG_NONE;
    char const* title = installing ? "Install extension" : allow_multiple ? "Select files" : "Select file";

    GVariant* filters = build_portal_filters(accepted_file_types);
    ScopeGuard unref_filters = [&] {
        if (filters)
            g_variant_unref(filters);
    };

    disarm_glib_sources();

    u64 token = m_next_token++;
    auto* request = new PortalRequest {
        .picker = make_weak_ptr(),
        .token = token,
        .target_id = view_id,
        .allow_multiple = allow_multiple,
        .installing = installing,
        .cancelled_by_owner = false,
    };
    GCancellable* cancellable = g_cancellable_new();
    m_glib->pending_requests.set(token, PendingEntry {
        .cancellable = cancellable,
        .view_id = view_id,
        .is_open = true,
        .cancelled_by_owner = &request->cancelled_by_owner,
    });

    g_main_context_push_thread_default(m_glib->context);
    ScopeGuard pop_context = [ctx = m_glib->context] { g_main_context_pop_thread_default(ctx); };

    xdp_portal_open_file(
        m_glib->portal,
        nullptr,
        title,
        filters,
        nullptr,
        nullptr,
        flags,
        cancellable,
        [](GObject* source_object, GAsyncResult* async_result, gpointer user_data) {
            auto req = adopt_own(*static_cast<PortalRequest*>(user_data));

            GError* error = nullptr;
            GVariant* result = xdp_portal_open_file_finish(XDP_PORTAL(source_object), async_result, &error);
            ScopeGuard cleanup = [&] {
                if (result)
                    g_variant_unref(result);
                if (error)
                    g_error_free(error);
            };

            auto* self = req->picker.ptr();
            if (!self || !self->m_glib)
                return;

            if (auto it = self->m_glib->pending_requests.find(req->token); it != self->m_glib->pending_requests.end()) {
                if (it->value.cancellable)
                    g_object_unref(it->value.cancellable);
                self->m_glib->pending_requests.remove(it);
            }

            if (req->cancelled_by_owner)
                return;

            if (req->installing) {
                if (result) {
                    auto paths = extract_local_paths(result);
                    if (paths.size() == 1)
                        self->m_hub.async_install_extension_from_file(paths.first());
                }
                return;
            }
            Vector<Web::HTML::SelectedFile> selected_files;
            if (result) {
                for (auto const& file_path : extract_local_paths(result)) {
                    auto file = WebView::create_selected_file(file_path);
                    if (file.is_error()) {
                        warnln("RuneFilePicker: unable to open file {}: {}", file_path, file.error());
                    } else {
                        selected_files.append(file.release_value());
                        if (!req->allow_multiple)
                            break;
                    }
                }
            } else if (error && !g_error_matches(error, G_IO_ERROR, G_IO_ERROR_CANCELLED)) {
                warnln("RuneFilePicker: open file portal failed: {}", error->message);
            }

            self->m_hub.async_view_file_picker_closed(req->target_id, selected_files);
        },
        request);

    schedule_glib_pump();
}

} // namespace Ladybird
