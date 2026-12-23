/*
 * Copyright (c) 2026-present, the Ladybird developers.
 *
 * SPDX-License-Identifier: BSD-2-Clause
 */

#pragma once

#include <AK/ByteString.h>
#include <AK/Function.h>
#include <AK/Noncopyable.h>
#include <AK/NonnullRefPtr.h>
#include <AK/Optional.h>
#include <AK/OwnPtr.h>
#include <AK/Types.h>
#include <AK/Vector.h>
#include <AK/Weakable.h>
#include <AK/kmalloc.h>
#include <Hub/HubServerEndpoint.h>
#include <LibCore/Notifier.h>
#include <LibCore/Timer.h>
#include <LibWebCommon/HTML/FileFilter.h>
#include <LibWebCommon/HTML/SelectedFile.h>

namespace Ladybird {

class RuneFilePicker final : public Weakable<RuneFilePicker> {
    AK_MAKE_NONCOPYABLE(RuneFilePicker);
    AK_MAKE_NONMOVABLE(RuneFilePicker);

public:
    AK_ALLOC_WITH_KMALLOC;

    explicit RuneFilePicker(HubServerEndpoint::Proxy& hub);
    ~RuneFilePicker();

    // HubClientEndpoint callbacks (wire from RuneBrowser overrides)
    void app_ask_user_for_download_path(u64 request_id, ByteString file, Optional<ByteString> initial_directory);
    void view_request_file_picker(u64 view_id, Web::HTML::FileFilter accepted_file_types, Web::HTML::AllowMultipleFiles allow_multiple_files);

    void choose_extension_to_install();
    void choose_proxy_import(Function<void(Optional<ByteString>)>);
    void choose_proxy_export(Function<void(Optional<ByteString>)>);
    void cancel_view(u64 view_id);

private:
    struct GlibState;

    void open_files(u64, Web::HTML::FileFilter, bool allow_multiple, bool installing);
    bool ensure_portal();
    void schedule_glib_pump();
    void pump_glib();
    void arm_glib_sources();
    void disarm_glib_sources();

    HubServerEndpoint::Proxy& m_hub;
    OwnPtr<GlibState> m_glib;
    Vector<NonnullRefPtr<Core::Notifier>> m_glib_notifiers;
    NonnullRefPtr<Core::Timer> m_glib_timer { Core::Timer::create() };
    ByteString m_last_download_directory;
    u64 m_next_token { 1 };
    bool m_pump_scheduled { false };
    bool m_pumping_glib { false };
};

} // namespace Ladybird
