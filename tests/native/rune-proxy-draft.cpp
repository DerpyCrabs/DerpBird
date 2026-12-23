/*
 * Copyright (c) 2026-present, the Ladybird developers.
 *
 * SPDX-License-Identifier: BSD-2-Clause
 */

#include "RuneProxyDraft.h"
#include <AK/JsonValue.h>
#include <LibHTTP/Proxy.h>
#include <LibURL/Parser.h>
#include <cstdio>

static JsonObject parse_object(StringView json)
{
    return MUST(JsonValue::from_string(json)).as_object();
}

static void expect_error_preserves_state(Ladybird::RuneProxyDraft& draft, JsonObject const& cmd)
{
    auto before_options = draft.options.serialized();
    auto before_active = draft.active;
    auto result = draft.edit(cmd);
    VERIFY(result.is_error());
    VERIFY(draft.options.serialized() == before_options);
    VERIFY(draft.active == before_active);
}

int main()
{
    Ladybird::RuneProxyDraft draft;
    draft.options = parse_object(R"({
        "schemaVersion": 2,
        "-startupProfileName": "main",
        "-customExtensionMeta": {"keep": true},
        "-derpbirdDomainRules": {"only.test": "main"},
        "+main": {
            "name": "main",
            "profileType": "FixedProfile",
            "color": "#99ccff",
            "customProfileMeta": 7,
            "fallbackProxy": {
                "scheme": "socks5",
                "host": "127.0.0.1",
                "port": 1080,
                "customEndpointMeta": "kept"
            },
            "bypassList": []
        }
    })"sv);
    draft.active = "main"_string;

    // 1. create FixedProfile, SwitchProfile, VirtualProfile with defaults
    MUST(draft.edit(parse_object(R"({"action":"create","name":"extra","profileType":"FixedProfile"})"sv)));
    {
        auto extra = draft.options.get_object("+extra"sv);
        VERIFY(extra.has_value());
        VERIFY(extra->get_string("name"sv) == "extra"sv);
        VERIFY(extra->get_string("profileType"sv) == "FixedProfile"sv);
        auto fb = extra->get_object("fallbackProxy"sv);
        VERIFY(fb.has_value());
        VERIFY(fb->get_string("scheme"sv) == "http"sv);
        VERIFY(fb->get_string("host"sv) == "127.0.0.1"sv);
        VERIFY(fb->get_u32("port"sv) == 8080u);
    }

    MUST(draft.edit(parse_object(R"({"action":"create","name":"router","profileType":"SwitchProfile"})"sv)));
    {
        auto router = draft.options.get_object("+router"sv);
        VERIFY(router.has_value());
        VERIFY(router->get_string("defaultProfileName"sv) == "direct"sv);
        VERIFY(router->get_array("rules"sv).has_value() && router->get_array("rules"sv)->is_empty());
    }

    MUST(draft.edit(parse_object(R"({"action":"create","name":"alias","profileType":"VirtualProfile"})"sv)));
    {
        auto alias = draft.options.get_object("+alias"sv);
        VERIFY(alias.has_value());
        VERIFY(alias->get_string("defaultProfileName"sv) == "direct"sv);
    }

    // Invalid creates are atomic
    expect_error_preserves_state(draft, parse_object(R"({"action":"create","name":"extra","profileType":"FixedProfile"})"sv));
    expect_error_preserves_state(draft, parse_object(R"({"action":"create","name":"direct","profileType":"FixedProfile"})"sv));
    expect_error_preserves_state(draft, parse_object(R"({"action":"create","name":"system","profileType":"FixedProfile"})"sv));
    expect_error_preserves_state(draft, parse_object(R"({"action":"create","name":"","profileType":"FixedProfile"})"sv));
    expect_error_preserves_state(draft, parse_object(R"({"action":"create","name":"pac","profileType":"PacProfile"})"sv));

    // 2. server: fallbackProxy + auth + metadata preservation + optional fields
    MUST(draft.edit(parse_object(R"({
        "action": "server",
        "name": "main",
        "field": "fallbackProxy",
        "scheme": "http",
        "host": "proxy.example.test",
        "port": "3128",
        "username": "alice",
        "password": "p@ss:word"
    })"sv)));
    {
        auto main = draft.options.get_object("+main"sv);
        VERIFY(main->get_string("color"sv) == "#99ccff"sv);
        VERIFY(main->get_u32("customProfileMeta"sv) == 7u);
        auto fb = main->get_object("fallbackProxy"sv);
        VERIFY(fb->get_string("scheme"sv) == "http"sv);
        VERIFY(fb->get_string("host"sv) == "proxy.example.test"sv);
        VERIFY(fb->get_u32("port"sv) == 3128u);
        VERIFY(fb->get_string("customEndpointMeta"sv) == "kept"sv);

        HTTP::ProxyConfiguration config;
        MUST(config.set_omega(draft.options, draft.active));
        auto resolved = config.proxy_for(URL::Parser::basic_parse("http://site.test/"sv).release_value());
        VERIFY(resolved.has_value());
        VERIFY(resolved->host == "proxy.example.test"sv);
        VERIFY(resolved->port == 3128u);
        VERIFY(resolved->userinfo == "alice:p%40ss%3Aword"sv);
    }

    // Add optional proxyForHttps with its own auth, then remove it via empty scheme
    MUST(draft.edit(parse_object(R"({
        "action": "server",
        "name": "main",
        "field": "proxyForHttps",
        "scheme": "https",
        "host": "tls.example.test",
        "port": "8443",
        "username": "bob",
        "password": "secret"
    })"sv)));
    VERIFY(draft.options.get_object("+main"sv)->has("proxyForHttps"sv));
    VERIFY(draft.options.get_object("+main"sv)->get_object("auth"sv)->has("proxyForHttps"sv));
    VERIFY(draft.options.get_object("+main"sv)->get_object("auth"sv)->has("fallbackProxy"sv));

    // Direct scheme on optional field
    MUST(draft.edit(parse_object(R"({
        "action": "server",
        "name": "main",
        "field": "proxyForHttp",
        "scheme": "direct"
    })"sv)));
    VERIFY(draft.options.get_object("+main"sv)->get_object("proxyForHttp"sv)->get_string("scheme"sv) == "direct"sv);

    // Removing optional fields via empty scheme removes both endpoint and its auth, preserving fallbackProxy auth
    MUST(draft.edit(parse_object(R"({"action":"server","name":"main","field":"proxyForHttps","scheme":""})"sv)));
    VERIFY(!draft.options.get_object("+main"sv)->has("proxyForHttps"sv));
    VERIFY(!draft.options.get_object("+main"sv)->get_object("auth"sv)->has("proxyForHttps"sv));
    VERIFY(draft.options.get_object("+main"sv)->get_object("auth"sv)->has("fallbackProxy"sv));

    MUST(draft.edit(parse_object(R"({"action":"server","name":"main","field":"proxyForHttp","scheme":""})"sv)));
    VERIFY(!draft.options.get_object("+main"sv)->has("proxyForHttp"sv));

    // Clearing auth on fallbackProxy removes auth object when empty
    MUST(draft.edit(parse_object(R"({
        "action": "server",
        "name": "main",
        "field": "fallbackProxy",
        "scheme": "socks5",
        "host": "127.0.0.1",
        "port": "1080",
        "username": "",
        "password": ""
    })"sv)));
    VERIFY(!draft.options.get_object("+main"sv)->has("auth"sv));

    // Clearing an inherited login must leave other configured servers intact.
    {
        auto imported = draft;
        auto main = imported.options.get_object("+main"sv);
        main->set("auth"sv, parse_object(R"({"all":{"username":"example","password":"synthetic"}})"sv));
        main->set("proxyForHttps"sv, parse_object(R"({"scheme":"http","host":"localhost","port":8080})"sv));
        MUST(imported.edit(parse_object(R"({
            "action":"server","name":"main","field":"fallbackProxy","scheme":"socks5",
            "host":"127.0.0.1","port":"1080","username":"","password":""
        })"sv)));
        auto auth = imported.options.get_object("+main"sv)->get_object("auth"sv);
        VERIFY(auth.has_value() && !auth->has("all"sv) && !auth->has("fallbackProxy"sv));
        VERIFY(auth->get_object("proxyForHttps"sv)->get_string("username"sv) == "example"sv);
    }

    // Invalid server edits are atomic
    expect_error_preserves_state(draft, parse_object(R"({"action":"server","name":"main","field":"fallbackProxy","scheme":""})"sv));
    expect_error_preserves_state(draft, parse_object(R"({"action":"server","name":"main","field":"fallbackProxy","scheme":"http","host":"127.0.0.1","port":"0"})"sv));
    expect_error_preserves_state(draft, parse_object(R"({"action":"server","name":"main","field":"fallbackProxy","scheme":"http","host":"127.0.0.1","port":"70000"})"sv));
    expect_error_preserves_state(draft, parse_object(R"({"action":"server","name":"main","field":"fallbackProxy","scheme":"http","host":"127.0.0.1","port":"abc"})"sv));
    expect_error_preserves_state(draft, parse_object(R"({"action":"server","name":"main","field":"fallbackProxy","scheme":"ftp","host":"127.0.0.1","port":"21"})"sv));
    expect_error_preserves_state(draft, parse_object(R"({"action":"server","name":"main","field":"fallbackProxy","scheme":"http","host":"bad host","port":"8080"})"sv));
    expect_error_preserves_state(draft, parse_object(R"({"action":"server","name":"router","field":"fallbackProxy","scheme":"http","host":"127.0.0.1","port":"8080"})"sv));

    // 3. bypass: multiline parsing, CRLF, trimming, empty lines, clearing
    MUST(draft.edit(parse_object(R"({"action":"bypass","name":"main","value":"<local>\r\n  10.0.0.0/8  \n\n*.internal.test\n"})"sv)));
    {
        auto bypass = draft.options.get_object("+main"sv)->get_array("bypassList"sv);
        VERIFY(bypass.has_value() && bypass->size() == 3);
        VERIFY(bypass->at(0).as_object().get_string("conditionType"sv) == "BypassCondition"sv);
        VERIFY(bypass->at(0).as_object().get_string("pattern"sv) == "<local>"sv);
        VERIFY(bypass->at(1).as_object().get_string("pattern"sv) == "10.0.0.0/8"sv);
        VERIFY(bypass->at(2).as_object().get_string("pattern"sv) == "*.internal.test"sv);
    }
    MUST(draft.edit(parse_object(R"({"action":"bypass","name":"extra","value":"   \n\r\n"})"sv)));
    VERIFY(draft.options.get_object("+extra"sv)->get_array("bypassList"sv)->is_empty());
    expect_error_preserves_state(draft, parse_object(R"({"action":"bypass","name":"router","value":"<local>"})"sv));

    // 4. default: valid edits + cycle rejection
    MUST(draft.edit(parse_object(R"({"action":"default","name":"alias","profileName":"main"})"sv)));
    VERIFY(draft.options.get_object("+alias"sv)->get_string("defaultProfileName"sv) == "main"sv);
    MUST(draft.edit(parse_object(R"({"action":"default","name":"router","profileName":"alias"})"sv)));
    VERIFY(draft.options.get_object("+router"sv)->get_string("defaultProfileName"sv) == "alias"sv);

    // Cycle: alias -> router -> alias must fail atomically
    expect_error_preserves_state(draft, parse_object(R"({"action":"default","name":"alias","profileName":"router"})"sv));
    // Self-cycle: router -> router must fail atomically
    expect_error_preserves_state(draft, parse_object(R"({"action":"default","name":"router","profileName":"router"})"sv));
    // Unknown target & FixedProfile target must fail atomically
    expect_error_preserves_state(draft, parse_object(R"({"action":"default","name":"router","profileName":"missing"})"sv));
    expect_error_preserves_state(draft, parse_object(R"({"action":"default","name":"main","profileName":"direct"})"sv));

    // 5. rule, move-rule, remove-rule
    MUST(draft.edit(parse_object(R"({"action":"rule","name":"router","index":0,"conditionType":"HostWildcardCondition","pattern":"*.one.test","profileName":"main"})"sv)));
    MUST(draft.edit(parse_object(R"({"action":"rule","name":"router","index":1,"conditionType":"UrlRegexCondition","pattern":"^https://two\\.test/","profileName":"extra"})"sv)));
    MUST(draft.edit(parse_object(R"({"action":"rule","name":"router","index":2,"conditionType":"IpCondition","pattern":"192.168.0.0/16","profileName":"direct"})"sv)));
    {
        auto rules = draft.options.get_object("+router"sv)->get_array("rules"sv);
        VERIFY(rules->size() == 3);
        VERIFY(rules->at(2).as_object().get_object("condition"sv)->get_string("ip"sv) == "192.168.0.0"sv);
        VERIFY(rules->at(2).as_object().get_object("condition"sv)->get_u32("prefixLength"sv) == 16u);
    }

    // Attach custom metadata to rule 0 and edit it in place
    draft.options.get_object("+router"sv)->get_array("rules"sv)->values()[0].as_object().set("customRuleMeta"sv, "preserved"sv);
    MUST(draft.edit(parse_object(R"({"action":"rule","name":"router","index":0,"conditionType":"HostWildcardCondition","pattern":"*.updated.test","profileName":"main"})"sv)));
    {
        auto const& r0 = draft.options.get_object("+router"sv)->get_array("rules"sv)->at(0).as_object();
        VERIFY(r0.get_string("customRuleMeta"sv) == "preserved"sv);
        VERIFY(r0.get_object("condition"sv)->get_string("pattern"sv) == "*.updated.test"sv);
    }

    // move-rule: 0 -> 2, then 2 -> 1
    MUST(draft.edit(parse_object(R"({"action":"move-rule","name":"router","index":0,"destination":2})"sv)));
    {
        auto rules = draft.options.get_object("+router"sv)->get_array("rules"sv);
        VERIFY(rules->at(0).as_object().get_string("profileName"sv) == "extra"sv);
        VERIFY(rules->at(1).as_object().get_string("profileName"sv) == "direct"sv);
        VERIFY(rules->at(2).as_object().get_string("profileName"sv) == "main"sv);
    }
    MUST(draft.edit(parse_object(R"({"action":"move-rule","name":"router","index":2,"destination":1})"sv)));
    {
        auto rules = draft.options.get_object("+router"sv)->get_array("rules"sv);
        VERIFY(rules->at(0).as_object().get_string("profileName"sv) == "extra"sv);
        VERIFY(rules->at(1).as_object().get_string("profileName"sv) == "main"sv);
        VERIFY(rules->at(2).as_object().get_string("profileName"sv) == "direct"sv);
    }

    // remove-rule: remove index 0 ("extra")
    MUST(draft.edit(parse_object(R"({"action":"remove-rule","name":"router","index":0})"sv)));
    {
        auto rules = draft.options.get_object("+router"sv)->get_array("rules"sv);
        VERIFY(rules->size() == 2);
        VERIFY(rules->at(0).as_object().get_string("profileName"sv) == "main"sv);
        VERIFY(rules->at(1).as_object().get_string("profileName"sv) == "direct"sv);
    }

    // Invalid rule / move-rule / remove-rule are atomic (including cycles and bad regex)
    expect_error_preserves_state(draft, parse_object(R"({"action":"rule","name":"router","index":3,"conditionType":"HostWildcardCondition","pattern":"a.test","profileName":"main"})"sv));
    expect_error_preserves_state(draft, parse_object(R"({"action":"rule","name":"router","index":-1,"conditionType":"HostWildcardCondition","pattern":"a.test","profileName":"main"})"sv));
    expect_error_preserves_state(draft, parse_object(R"({"action":"rule","name":"router","index":2,"conditionType":"UrlRegexCondition","pattern":"[","profileName":"main"})"sv));
    expect_error_preserves_state(draft, parse_object(R"({"action":"rule","name":"router","index":2,"conditionType":"HostWildcardCondition","pattern":"loop.test","profileName":"router"})"sv));
    expect_error_preserves_state(draft, parse_object(R"({"action":"move-rule","name":"router","index":0,"destination":2})"sv));
    expect_error_preserves_state(draft, parse_object(R"({"action":"remove-rule","name":"router","index":2})"sv));

    // 6. rename updates profile key, name, active, -startupProfileName, defaultProfileName, rules, and -derpbirdDomainRules
    MUST(draft.edit(parse_object(R"({"action":"rename","name":"main","value":"primary"})"sv)));
    VERIFY(draft.active == "primary"sv);
    VERIFY(!draft.options.has("+main"sv));
    VERIFY(draft.options.has("+primary"sv));
    VERIFY(draft.options.get_object("+primary"sv)->get_string("name"sv) == "primary"sv);
    VERIFY(draft.options.get_object("+primary"sv)->get_string("color"sv) == "#99ccff"sv);
    VERIFY(draft.options.get_string("-startupProfileName"sv) == "primary"sv);
    VERIFY(draft.options.get_object("+alias"sv)->get_string("defaultProfileName"sv) == "primary"sv);
    VERIFY(draft.options.get_object("+router"sv)->get_array("rules"sv)->at(0).as_object().get_string("profileName"sv) == "primary"sv);
    VERIFY(draft.options.get_object("-derpbirdDomainRules"sv)->get_string("only.test"sv) == "primary"sv);
    VERIFY(draft.options.get_object("-customExtensionMeta"sv)->get_bool("keep"sv) == true);

    // Invalid renames are atomic
    expect_error_preserves_state(draft, parse_object(R"({"action":"rename","name":"primary","value":"extra"})"sv));
    expect_error_preserves_state(draft, parse_object(R"({"action":"rename","name":"primary","value":"direct"})"sv));
    expect_error_preserves_state(draft, parse_object(R"({"action":"rename","name":"missing","value":"other"})"sv));

    // 7. delete: rejects active or referenced profile, succeeds on unreferenced profile
    expect_error_preserves_state(draft, parse_object(R"({"action":"delete","name":"primary"})"sv));
    expect_error_preserves_state(draft, parse_object(R"({"action":"delete","name":"alias"})"sv));
    MUST(draft.edit(parse_object(R"({"action":"delete","name":"extra"})"sv)));
    VERIFY(!draft.options.has("+extra"sv));
    expect_error_preserves_state(draft, parse_object(R"({"action":"delete","name":"extra"})"sv));

    // 8. Unknown/missing action is atomic
    expect_error_preserves_state(draft, parse_object(R"({"action":"nope"})"sv));
    expect_error_preserves_state(draft, parse_object(R"({})"sv));

    puts("RuneProxyDraft tests passed.");
    return 0;
}
