#pragma once

#include <AK/Utf8View.h>
#include <LibUnicode/CharacterTypes.h>
#include <AK/HashTable.h>
#include <AK/JsonArray.h>
#include <AK/JsonObject.h>
#include <AK/JsonValue.h>
#include <AK/Optional.h>
#include <AK/StdLibExtras.h>
#include <AK/String.h>
#include <AK/StringBuilder.h>
#include <AK/StringView.h>
#include <AK/Vector.h>
#include <AK/kmalloc.h>
#include <algorithm>

namespace Ladybird {

// Preorder indices let a closed branch skip its whole subtree. Only a window of
// visible rows crosses the WebUI bridge, even when a search opens every branch.
class DerpBirdJSONPreview {
public:
    AK_ALLOC_WITH_KMALLOC;

    explicit DerpBirdJSONPreview(JsonValue const& root)
    {
        append(root, "$"_string, -1, 0);
    }

    explicit DerpBirdJSONPreview(String body)
        : m_raw(AK::move(body))
    {
    }

    JsonObject page(String const& query, bool sensitive, int match, int start, int count, int toggle, bool locate)
    {
        if (!m_ready || query != m_query || sensitive != m_sensitive || (locate && m_manual_change && !query.is_empty())) {
            m_manual_change = false;
            m_query = query;
            m_sensitive = sensitive;
            m_matches.clear();
            if (m_raw.has_value())
                build_text_rows(query, sensitive);
            if (!query.is_empty()) {
                auto query_view = query.bytes_as_string_view();
                bool query_has_colon = query_view.contains(':');
                int opened_through = 0;
                HashTable<int> parents;
                for (int id = 0; id < static_cast<int>(m_rows.size()); ++id) {
                    auto const& row = m_rows[id];
                    auto key_view = row.key.bytes_as_string_view();
                    auto value_view = row.value.bytes_as_string_view();
                    bool matched = contains_substring(key_view, query_view, sensitive)
                        || contains_substring(value_view, query_view, sensitive);
                    if (!matched && query_has_colon) {
                        auto combined = MUST(String::formatted("{}: {}", row.key, row.value));
                        matched = contains_substring(combined.bytes_as_string_view(), query_view, sensitive);
                    }
                    if (!matched)
                        continue;
                    m_matches.append(id);
                    for (int p = row.parent; p >= 0 && !parents.contains(p); p = m_rows[p].parent) {
                        parents.set(p);
                        m_rows[p].expanded = true;
                    }
                    for (int i = max(id, opened_through); i < row.end; ++i)
                        m_rows[i].expanded = m_rows[i].branch;
                    opened_through = max(opened_through, row.end);
                }
            }
            m_ready = false;
        }
        if (toggle >= 0 && toggle < static_cast<int>(m_rows.size()) && m_rows[toggle].branch) {
            m_rows[toggle].expanded = !m_rows[toggle].expanded;
            m_manual_change = true;
            m_ready = false;
        }
        if (!m_ready) {
            m_visible.clear();
            for (int id = 0; id < static_cast<int>(m_rows.size());) {
                m_visible.append(id);
                auto const& row = m_rows[id];
                id = row.branch && !row.expanded ? row.end : id + 1;
            }
            m_ready = true;
        }
        int total = static_cast<int>(m_matches.size());
        int index = total ? ((match % total) + total) % total : 0;
        int active = total ? m_matches[index] : -1;
        int position = -1;
        if (locate && active >= 0) {
            position = static_cast<int>(std::lower_bound(m_visible.begin(), m_visible.end(), active) - m_visible.begin());
            start = max(0, position - 8);
        }
        int visible_size = static_cast<int>(m_visible.size());
        start = clamp(start, 0, visible_size);
        JsonArray rows;
        int end = min(start + clamp(count, 1, 1024), visible_size);
        for (int i = start; i < end; ++i) {
            int id = m_visible[i];
            auto const& row = m_rows[id];
            JsonObject entry;
            entry.set("id"sv, id);
            entry.set("depth"sv, row.depth);
            entry.set("key"sv, excerpt(row.key));
            entry.set("value"sv, excerpt(row.value));
            entry.set("branch"sv, row.branch);
            entry.set("expanded"sv, row.expanded);
            rows.must_append(AK::move(entry));
        }
        JsonObject result;
        result.set("rows"sv, AK::move(rows));
        result.set("start"sv, start);
        result.set("length"sv, visible_size);
        result.set("matches"sv, total);
        result.set("match"sv, index);
        result.set("active"sv, active);
        result.set("position"sv, position);
        return result;
    }

private:
    struct Match {
        size_t start;
        size_t end;
    };

    static Optional<Match> find_substring(StringView haystack, StringView needle, bool sensitive)
    {
        if (needle.is_empty())
            return Match { 0, 0 };
        if (sensitive) {
            if (auto offset = haystack.find(needle); offset.has_value())
                return Match { *offset, *offset + needle.length() };
            return {};
        }
        // Keep offsets in the original UTF-8. Case folding can change the
        // encoded length, e.g. the Kelvin sign and the letter K.
        Utf8View text { haystack };
        Utf8View pattern { needle };
        for (auto start = text.begin(); start != text.end(); ++start) {
            auto current = start;
            auto query = pattern.begin();
            while (query != pattern.end() && current != text.end()
                && Unicode::canonicalize(*current, true) == Unicode::canonicalize(*query, true)) {
                ++current;
                ++query;
            }
            if (query == pattern.end())
                return Match { text.byte_offset_of(start), text.byte_offset_of(current) };
        }
        return {};
    }

    static bool contains_substring(StringView haystack, StringView needle, bool sensitive)
    {
        return find_substring(haystack, needle, sensitive).has_value();
    }

    static size_t floor_utf8_boundary(StringView text, size_t offset)
    {
        if (offset >= text.length())
            return text.length();
        while (offset > 0 && (static_cast<u8>(text[offset]) & 0xC0) == 0x80)
            --offset;
        return offset;
    }

    // Keep a single long scalar from turning a visible window into a full-body
    // transfer. The Response tab exposes the complete text in bounded rows.
    String excerpt(String const& text) const
    {
        constexpr size_t limit = 2048;
        auto view = text.bytes_as_string_view();
        if (view.length() <= limit)
            return text;
        size_t hit = 0;
        if (!m_query.is_empty()) {
            if (auto found = find_substring(view, m_query.bytes_as_string_view(), m_sensitive); found.has_value())
                hit = found->start;
        }
        size_t start = hit > 64 ? floor_utf8_boundary(view, hit - 64) : 0;
        size_t end = min(start + limit, view.length());
        if (end < view.length()) {
            end = floor_utf8_boundary(view, end);
            if (end <= start) {
                end = start + 1;
                while (end < view.length() && (static_cast<u8>(view[end]) & 0xC0) == 0x80)
                    ++end;
            }
        }
        StringBuilder builder;
        if (start > 0)
            builder.append("…"sv);
        builder.append(view.substring_view(start, end - start));
        if (end < view.length())
            builder.append("…"sv);
        return MUST(builder.to_string());
    }

    void build_text_rows(String const& query, bool sensitive)
    {
        m_rows.clear();
        auto raw = m_raw->bytes_as_string_view();
        auto query_view = query.bytes_as_string_view();
        size_t start = 0;
        int line = 1;
        auto newline = raw.find('\n');
        for (;;) {
            size_t line_end = newline.value_or(raw.length());
            size_t end = min(start + 2048, line_end);
            if (end < line_end) {
                end = floor_utf8_boundary(raw, end);
                if (end <= start) {
                    end = start + 1;
                    while (end < line_end && (static_cast<u8>(raw[end]) & 0xC0) == 0x80)
                        ++end;
                }
                // Keep a hit straddling a display row in one piece.
                if (!query_view.is_empty()) {
                    auto span = sensitive ? query_view.length() : query_view.length() * 4;
                    auto from = end > start + span ? floor_utf8_boundary(raw, end - span) : start;
                    auto through = floor_utf8_boundary(raw, min(line_end, end + span));
                    auto hit = find_substring(raw.substring_view(from, through - from), query_view, sensitive);
                    if (hit.has_value() && from + hit->start < end && from + hit->end > end)
                        end = from + (from + hit->start == start ? hit->end : hit->start);
                }
            }
            m_rows.append({ String::number(line), MUST(String::from_utf8(raw.substring_view(start, end - start))), -1, 0, static_cast<int>(m_rows.size() + 1), false, false });
            if (end == line_end) {
                if (!newline.has_value())
                    break;
                start = end + 1;
                newline = raw.find('\n', start);
                ++line;
            } else {
                start = end;
            }
        }
    }

    Optional<String> m_raw;
    struct Row {
        String key, value;
        int parent, depth, end;
        bool branch, expanded;
    };

    void append(JsonValue const& value, String key, int parent, int depth)
    {
        int id = static_cast<int>(m_rows.size());
        bool branch = value.is_array() || value.is_object();
        m_rows.append({ AK::move(key), String {}, parent, depth, id + 1, branch, id < 4 });
        if (value.is_array()) {
            auto const& array = value.as_array();
            m_rows[id].value = MUST(String::formatted("Array({})", array.size()));
            int i = 0;
            for (auto const& child : array.values())
                append(child, String::number(i++), id, depth + 1);
        } else if (value.is_object()) {
            auto const& object = value.as_object();
            m_rows[id].value = MUST(String::formatted("{{{}}}", object.size()));
            object.for_each_member([&](auto const& name, auto const& child) {
                append(child, name, id, depth + 1);
            });
        } else {
            m_rows[id].value = value.serialized();
        }
        m_rows[id].end = static_cast<int>(m_rows.size());
    }

    Vector<Row> m_rows;
    Vector<int> m_visible, m_matches;
    String m_query;
    bool m_sensitive { false }, m_ready { false }, m_manual_change { false };
};

}
