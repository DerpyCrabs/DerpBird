#include "RuneScreenSharing.h"
#include "TemporaryDirectory.h"
#include <LibCore/Timer.h>
#include <sys/stat.h>
#include <unistd.h>

int main()
{
    Core::EventLoop loop;
    TemporaryDirectory directory;
    auto helper = directory.child("DisplayCapture"sv).to_byte_string();
    // Stand in for the portal process. Verify its channel and stop signal
    // without connecting to a desktop session, PipeWire or D-Bus.
    auto file = ::open(helper.characters(), O_WRONLY | O_CREAT | O_EXCL, 0700);
    VERIFY(file >= 0);
    auto script = "#!/bin/sh\nprintf frame >&3 || exit 1\nprintf ready\nread stop\nprintf stopped >&3\n"sv;
    VERIFY(::write(file, script.characters_without_null_termination(), script.length()) == static_cast<ssize_t>(script.length()));
    VERIFY(::close(file) == 0);
    WebView::set_helper_process_directory_for_testing(directory.byte_path());
    Ladybird::RuneScreenSharing sharing;
    auto pipe = MUST(Core::System::pipe2(O_CLOEXEC | O_NONBLOCK));
    int changes = 0;
    sharing.on_change = [&](u64 view) {
        VERIFY(view == 42);
        ++changes;
    };
    MUST(sharing.start(42, IPC::File::adopt_handle(move(pipe[1]))));
    VERIFY(!sharing.active(42));
    auto timeout = Core::Timer::create_single_shot(AK::Duration::from_seconds(5), [] { VERIFY_NOT_REACHED(); });
    timeout->start();
    loop.spin_until([&] { return changes == 1; });
    VERIFY(sharing.active(42) && !sharing.active(43));
    sharing.stop(42);
    loop.spin_until([&] { return changes == 2; });
    VERIFY(!sharing.active(42));
    char result[16];
    auto bytes = ::read(pipe[0].fd(), result, sizeof(result));
    VERIFY(bytes == 12 && StringView(result, 12) == "framestopped"sv);
    return 0;
}
