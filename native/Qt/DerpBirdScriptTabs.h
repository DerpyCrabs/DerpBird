#pragma once

#include <AK/Function.h>
#include <AK/JsonValue.h>
#include <LibURL/Parser.h>
#include <LibWeb/Page/DerpBirdValueProtocol.h>
#include <LibWebView/WebContentPage.h>
#include <AK/HashMap.h>
#include <AK/WeakPtr.h>
#include <LibCore/Timer.h>
#include <memory>

namespace Ladybird {

// Handles belong to the requesting script capability, never a page-supplied tab ID.
// A close notification is a bounded long-poll, not a repeating JavaScript timer.
class DerpBirdScriptTabs final : public Weakable<DerpBirdScriptTabs> {
public:
    struct Lifetime {
        ~Lifetime()
        {
            if (on_closed)
                on_closed();
        }
        Function<void()> on_closed;
    };
    struct Handle {
        std::weak_ptr<Lifetime> lifetime;
        Function<void()> close;
    };
    using Open = Function<ErrorOr<Handle>(WebView::WebContentPage&, URL::URL const&, JsonObject const&)>;
    using Completion = Function<void(ErrorOr<ByteBuffer>)>;
    Open on_open;
    Function<void(WebView::WebContentPage&, URL::URL const&, JsonObject const&, Function<void(ErrorOr<Handle>)>)> on_open_async;
    ErrorOr<void> dispatch(WebView::WebContentPage& page, String const& token,
        Web::DerpBirdValueProtocol::Request const& request, Function<bool()> valid, Completion completion)
    {
        using Protocol = Web::DerpBirdValueProtocol;
        auto key = TRY(String::formatted("{}:{}", token, request.key));
        // Release revoked handles without closing their independent browser tabs.
        m_handles.remove_all_matching([](auto const&, auto const& item) { return !item->valid(); });
        if (request.method == Protocol::Method::TabOpen || request.method == Protocol::Method::TabOpenLegacy) {
            if (!on_open && !on_open_async) return Error::from_string_literal("Tab host is unavailable");
            if (m_handles.contains(key) || m_handles.size() >= 256) return Error::from_string_literal("Too many or duplicate userscript tabs");
            size_t count = 0;
            for (auto const& [_, item] : m_handles) if (item->token == token) ++count;
            if (count >= 32) return Error::from_string_literal("Userscript tab limit reached");
            auto json = TRY(JsonValue::from_string(request.updates[0].value->bytes()));
            if (!json.is_object()) return Error::from_string_literal("Invalid tab options");
            auto const& options = json.as_object();
            auto text = options.get_string("url"sv);
            auto url = text.has_value() ? URL::Parser::basic_parse(*text) : Optional<URL::URL> {};
            if (!url.has_value() || !(url->scheme() == "http"sv || url->scheme() == "https"sv || url->serialize() == "about:blank"sv))
                return Error::from_string_literal("Unsupported userscript tab URL");
            for (auto flag : { "active"sv, "setParent"sv, "incognito"sv })
                if (options.has(flag) && !options.get_bool(flag).has_value()) return Error::from_string_literal("Invalid tab option");
            if (auto insert = options.get("insert"sv); insert.has_value() && !insert->is_bool()
                && (!options.get_integer<int>("insert"sv).has_value() || *options.get_integer<int>("insert"sv) < 0))
                return Error::from_string_literal("Invalid tab insertion index");
            if (on_open_async) {
                auto entry = std::make_shared<Entry>(token, Handle {}, move(valid));
                m_handles.set(key, entry);
                on_open_async(page, *url, options, [self = make_weak_ptr(), entry, key, completion = move(completion)](ErrorOr<Handle> handle) mutable {
                    if (!self) return;
                    if (handle.is_error()) { self->m_handles.remove(key); completion(handle.release_error()); return; }
                    entry->handle = handle.release_value();
                    if (!entry->valid()) { self->m_handles.remove(key); return; }
                    completion(Protocol::encode(Protocol::Response { Protocol::Kind::Revision, {}, {}, {}, 0 }));
                });
            } else {
                auto handle = TRY(on_open(page, *url, options));
                m_handles.set(key, std::make_shared<Entry>(token, move(handle), move(valid)));
                completion(Protocol::encode(Protocol::Response { Protocol::Kind::Revision, {}, {}, {}, 0 }));
            }
            return {};
        }
        auto entry = m_handles.get(key).value_or(nullptr);
        if (request.method == Protocol::Method::TabClose) {
            if (entry && !entry->handle.lifetime.expired()) entry->handle.close();
            completion(Protocol::encode(Protocol::Response { Protocol::Kind::Revision, {}, {}, {}, 0 }));
            return {};
        }
        if (!entry || entry->handle.lifetime.expired()) {
            m_handles.remove(key);
            completion(reply(true));
            return {};
        }
        if (entry->watch)
            return Error::from_string_literal("Tab already has a close observer");
        entry->completion = move(completion);
        auto finish = [self = make_weak_ptr(), key, weak = std::weak_ptr<Entry>(entry)] {
            auto current = weak.lock();
            if (!self || !current || !current->completion)
                return;
            current->watch.clear();
            auto callback = move(current->completion);
            bool closed = current->handle.lifetime.expired();
            if (closed)
                self->m_handles.remove(key);
            if (current->valid())
                callback(reply(closed));
        };
        entry->handle.lifetime.lock()->on_closed = [finish] { finish(); };
        entry->watch = Core::Timer::create_single_shot(AK::Duration::from_seconds(20), move(finish));
        entry->watch->start();
        return {};
    }
private:
    static ErrorOr<ByteBuffer> reply(bool closed)
    {
        using Protocol = Web::DerpBirdValueProtocol;
        return Protocol::encode(Protocol::Response { Protocol::Kind::Network, {},
            TRY(ByteBuffer::copy((closed ? "closed"sv : "open"sv).bytes())), {}, 0 });
    }
    struct Entry {
        Entry(String token, Handle handle, Function<bool()> valid) : token(move(token)), handle(move(handle)), valid(move(valid)) { }
        String token;
        Handle handle;
        Function<bool()> valid;
        RefPtr<Core::Timer> watch;
        Completion completion;
    };
    HashMap<String, std::shared_ptr<Entry>> m_handles;
};

}
