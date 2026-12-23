#include <DerpBirdSecretService.h>
#include <LibCore/EventLoop.h>
#include <LibCore/Timer.h>
#include <thread>
#include <chrono>
#include <cstdio>

using Service = Ladybird::DerpBirdSecretService;
static Service::Result execute(Service& service, Service::Request request)
{
    auto deadline = Core::Timer::create_single_shot(AK::Duration::from_seconds(5), [] { VERIFY_NOT_REACHED(); });
    Optional<Service::Result> result;
    TRY(service.submit(move(request), [&](auto reply) { result = move(reply); }));
    deadline->start();
    Core::EventLoop::current().spin_until([&] { return result.has_value(); });
    VERIFY(result.has_value());
    return result.release_value();
}
int main(int argc, char**)
{
    Core::EventLoop loop;
    Service service;
    auto request = [](Service::Operation operation) { return Service::Request { operation, "worker-profile"_string, "worker-credential"_string, {} }; };
    if (argc > 1) {
        VERIFY(execute(service, request(Service::Operation::Get)).is_error());
    } else {
        MUST(execute(service, request(Service::Operation::Remove)));
        VERIFY(!MUST(execute(service, request(Service::Operation::Get))).has_value());
        auto put = request(Service::Operation::Put);
        auto data = "worker\0binary\xff"sv;
        put.secret = Ladybird::DerpBirdSecret { secret_value_new(data.characters_without_null_termination(), data.length(), "application/octet-stream") };
        MUST(execute(service, move(put)));
        auto result = MUST(execute(service, request(Service::Operation::Get)));
        VERIFY(result.has_value() && StringView(result->bytes()) == data);
        MUST(execute(service, request(Service::Operation::Remove)));
        VERIFY(!MUST(execute(service, request(Service::Operation::Get))).has_value());
    }
    bool closed = false;
    MUST(service.close([&] { closed = true; }));
    loop.spin_until([&] { return closed; });
    std::puts("Real platform secret operations complete on worker and shut down cleanly");
}
