#include <DerpBirdValueService.h>
#include <LibCore/ElapsedTimer.h>
#include <LibCore/EventLoop.h>
#include <LibCore/System.h>
#include <LibCore/Timer.h>
#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <string>
#include <thread>

using Service = Ladybird::DerpBirdValueService;

struct TemporaryDirectory {
    std::string path;

    TemporaryDirectory()
    {
        auto tmpl = (std::filesystem::temp_directory_path() / "derpbird-value-service-XXXXXX").string();
        auto* created = ::mkdtemp(tmpl.data());
        VERIFY(created != nullptr);
        path = created;
    }

    ~TemporaryDirectory()
    {
        std::error_code ec;
        std::filesystem::remove_all(path, ec);
    }

    String child(StringView name) const
    {
        return MUST(String::formatted("{}/{}", StringView { path.data(), path.size() }, name));
    }
};

static void spin_with_deadline(Function<bool()> done, i64 timeout_ms = 5000)
{
    bool timed_out = false;
    auto deadline = Core::Timer::create_single_shot(AK::Duration::from_milliseconds(timeout_ms), [&] {
        timed_out = true;
    });
    deadline->start();
    Core::EventLoop::current().spin_until([&] { return done() || timed_out; });
    deadline->stop();
}

static ErrorOr<Service::Response> request(Service& service, Service::Request request)
{
    Optional<ErrorOr<Service::Response>> result;
    bool returned = false;
    TRY(service.submit(move(request), [&](auto response) {
        VERIFY(returned && service.is_owner_thread());
        result = move(response);
    }));
    returned = true;
    spin_with_deadline([&] { return result.has_value(); });
    VERIFY(result.has_value());
    return result.release_value();
}

static Service::Request write(StringView payload)
{
    Service::Request request { Service::Operation::Apply, "script"_string, {}, {}, {} };
    request.updates.append({ "value"_string, MUST(ByteBuffer::copy(payload.bytes())) });
    return request;
}

static void close(Service& service)
{
    bool closed = false;
    MUST(service.close([&] {
        VERIFY(service.is_owner_thread());
        closed = true;
    }));
    VERIFY(service.submit(write("rejected"sv), [](auto) { VERIFY_NOT_REACHED(); }).is_error());
    spin_with_deadline([&] { return closed; });
    VERIFY(closed && service.pending() == 0);
}

int main()
{
    Core::EventLoop loop;
    TemporaryDirectory temporary;
    auto directory = temporary.child("persistent"sv);
    {
        Service service(directory, false);
        VERIFY(service.is_owner_thread());
        bool other_thread_is_owner = true;
        std::thread([&] { other_thread_is_owner = service.is_owner_thread(); }).join();
        VERIFY(!other_thread_is_owner);

        auto result = MUST(request(service, write("persisted"sv)));
        VERIFY(result.get<i64>() == 1);
        auto db_stat = MUST(Core::System::stat(MUST(String::formatted("{}/Values.db", directory))));
        VERIFY((db_stat.st_mode & (S_IRGRP | S_IROTH | S_IWGRP | S_IWOTH)) == 0);
        auto locked = MUST(Database::Database::create(ByteString(directory.bytes_as_string_view()), "Values"sv));
        MUST(locked->execute_raw("BEGIN IMMEDIATE"));
        int heartbeats = 0;
        auto heartbeat = Core::Timer::create_repeating(AK::Duration::from_milliseconds(5), [&] { ++heartbeats; });
        heartbeat->start();
        auto elapsed = Core::ElapsedTimer::start_new();
        VERIFY(request(service, write("blocked"sv)).is_error());
        auto lock_wait = elapsed.elapsed_milliseconds();
        heartbeat->stop();
        VERIFY(lock_wait >= 150 && heartbeats >= 5);
        std::printf("Writer lock waited %lld ms on worker; UI event loop delivered %d timer ticks\n", static_cast<long long>(lock_wait), heartbeats);
        MUST(locked->execute_raw("ROLLBACK"));
        auto stored = MUST(request(service, { Service::Operation::Get, "script"_string, "value"_string, {}, {} }));
        VERIFY(StringView(stored.get<Optional<ByteBuffer>>()->bytes()) == "persisted"sv);
        close(service);
    }
    {
        Service reopened(directory, false);
        auto result = MUST(request(reopened, { Service::Operation::Get, "script"_string, "value"_string, {}, {} }));
        VERIFY(StringView(result.get<Optional<ByteBuffer>>()->bytes()) == "persisted"sv);
        // Completion order and close-after-drain follow accepted request order.
        int replies = 0;
        MUST(reopened.submit(write("queued-one"sv), [&](auto result) { VERIFY(!result.is_error() && replies++ == 0); }));
        MUST(reopened.submit(write("queued-two"sv), [&](auto result) { VERIFY(!result.is_error() && replies++ == 1); }));
        bool done = false;
        MUST(reopened.close([&] {
            VERIFY(replies == 2);
            done = true;
        }));
        spin_with_deadline([&] { return done; });
        VERIFY(done);
    }
    {
        // Destructor fallback persists accepted work without running callbacks
        // into destroyed receiver objects.
        Service transient(directory, false);
        transient.set_change_callback([](auto const&, auto const&, auto const&, u64) { VERIFY_NOT_REACHED(); });
        for (int i = 0; i < 128; ++i)
            MUST(transient.submit(write("destructor-drain"sv), [](auto) { VERIFY_NOT_REACHED(); }));
    }
    {
        Service reopened(directory, false);
        auto result = MUST(request(reopened, { Service::Operation::Get, "script"_string, "value"_string, {}, {} }));
        VERIFY(StringView(result.get<Optional<ByteBuffer>>()->bytes()) == "destructor-drain"sv);
        close(reopened);
    }
    {
        auto private_path = temporary.child("must-not-exist"sv);
        Service private_service(private_path, true);
        MUST(request(private_service, write("private"sv)));
        VERIFY(Core::System::stat(private_path).is_error());
        close(private_service);
        Service fresh_private(private_path, true);
        auto result = MUST(request(fresh_private, { Service::Operation::Get, "script"_string, "value"_string, {}, {} }));
        VERIFY(!result.get<Optional<ByteBuffer>>().has_value());
        close(fresh_private);
    }
    {
        Service bounded({}, true);
        int replies = 0;
        for (int i = 0; i < 128; ++i)
            MUST(bounded.submit({ Service::Operation::Snapshot, "script"_string, {}, {}, {} }, [&](auto result) {
                VERIFY(!result.is_error());
                ++replies;
            }));
        VERIFY(bounded.submit({ Service::Operation::Snapshot, "script"_string, {}, {}, {} }, [](auto) { VERIFY_NOT_REACHED(); }).is_error());
        // Closing while requests wait must drain the entire accepted FIFO.
        bool drained = false;
        MUST(bounded.close([&] { drained = true; }));
        spin_with_deadline([&] { return drained; });
        VERIFY(drained && replies == 128 && bounded.pending() == 0);
    }
    {
        Service observed({}, true);
        Vector<String> events;
        observed.set_change_callback([&](String const& scope, String const& origin, Service::Store::Commit const& commit, u64 sequence) {
            VERIFY(sequence > 0);
            VERIFY(observed.is_owner_thread());
            VERIFY(scope == "script"sv && origin == "writer-token"sv);
            VERIFY(commit.changes.size() == 1 && commit.changes[0].key == "value"sv);
            auto const& change = commit.changes[0];
            auto old_value = change.old_value.has_value() ? StringView(change.old_value->bytes()) : "absent"sv;
            auto new_value = change.new_value.has_value() ? StringView(change.new_value->bytes()) : "absent"sv;
            events.append(MUST(String::formatted("{}:{}:{}", commit.revision, old_value, new_value)));
        });
        auto first = write("a"sv);
        first.origin_token = "writer-token"_string;
        VERIFY(MUST(request(observed, move(first))).get<i64>() == 1);
        VERIFY(events.size() == 1 && events[0] == "1:absent:a"sv);
        auto noop = write("a"sv);
        noop.origin_token = "writer-token"_string;
        VERIFY(MUST(request(observed, move(noop))).get<i64>() == 2);
        VERIFY(events.size() == 1);
        auto second = write("b"sv);
        second.origin_token = "writer-token"_string;
        VERIFY(MUST(request(observed, move(second))).get<i64>() == 3);
        VERIFY(events.size() == 2 && events[1] == "3:a:b"sv);
        auto stale = write("stale"sv);
        stale.expected_revision = 1;
        stale.origin_token = "writer-token"_string;
        VERIFY(request(observed, move(stale)).is_error());
        VERIFY(events.size() == 2);
        Service::Request deletion { Service::Operation::Apply, "script"_string, {}, { { "value"_string, {} } }, {}, "writer-token"_string };
        VERIFY(MUST(request(observed, move(deletion))).get<i64>() == 4);
        VERIFY(events.size() == 3 && events[2] == "4:b:absent"sv);
        // Removing the delivery callback also removes old/new capture overhead.
        observed.set_change_callback({});
        MUST(request(observed, write("silent"sv)));
        VERIFY(events.size() == 3);
        int self_removed = 0;
        observed.set_change_callback([&](auto const&, auto const&, auto const&, u64) {
            observed.set_change_callback({});
            ++self_removed;
        });
        MUST(request(observed, write("self-remove"sv)));
        MUST(request(observed, write("after-remove"sv)));
        VERIFY(self_removed == 1);
        close(observed);
    }
    {
        Service bounded_events({}, true);
        bounded_events.set_change_callback([](auto const&, auto const&, auto const&, u64) {});
        size_t accepted = 0, completed = 0;
        for (size_t i = 0; i < 128; ++i) {
            auto queued = bounded_events.submit(write("event"sv), [&](auto result) {
                VERIFY(!result.is_error());
                ++completed;
            });
            if (queued.is_error())
                break;
            ++accepted;
        }
        // Small requests wait for bounded reply capacity instead of failing.
        VERIFY(accepted == 128 && bounded_events.pending() == accepted);
        spin_with_deadline([&] { return completed == accepted; });
        VERIFY(completed == accepted);
        close(bounded_events);
    }
    {
        Service invalid("relative-path"_string, false);
        VERIFY(request(invalid, write("no"sv)).is_error());
        VERIFY(request(invalid, write("still-no"sv)).is_error());
        close(invalid);
    }
    std::puts("Userscript value worker checks passed");
}
