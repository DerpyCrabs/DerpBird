#pragma once

#include <AK/ByteBuffer.h>
#include <AK/ByteString.h>
#include <AK/HashTable.h>
#include <AK/JsonArray.h>
#include <AK/JsonObject.h>
#include <AK/LexicalPath.h>
#include <AK/ScopeGuard.h>
#include <AK/String.h>
#include <AK/Vector.h>
#include <AK/kmalloc.h>
#include <LibCore/Directory.h>
#include <LibCore/File.h>
#include <LibCore/System.h>
#include <LibWeb/Page/DerpBirdScriptRegistry.h>
#include <errno.h>
#include <unistd.h>

namespace Ladybird {

// One instance per profile, shared by windows. Callers publish changes only
// after replace() succeeds; neither validation nor I/O failure changes state.
class DerpBirdScriptStore {
public:
    AK_ALLOC_WITH_KMALLOC;
    explicit DerpBirdScriptStore(String path)
        : m_path(move(path))
    {
    }

    JsonArray const& items() const { return m_items; }
    u64 revision() const { return m_revision; }

    ErrorOr<void> load()
    {
        auto file_or_error = Core::File::open(m_path.bytes_as_string_view(), Core::File::OpenMode::Read);
        if (file_or_error.is_error()) {
            if (file_or_error.error().is_errno() && file_or_error.error().code() == ENOENT)
                return {};
            return Error::from_string_literal("Cannot read userscripts");
        }
        auto file = file_or_error.release_value();
        auto stat_or_error = file->stat();
        if (stat_or_error.is_error() || !S_ISREG(stat_or_error.value().st_mode))
            return Error::from_string_literal("Cannot read userscripts");
        if (stat_or_error.value().st_size < 0 || static_cast<u64>(stat_or_error.value().st_size) > max_file_bytes)
            return Error::from_string_literal("Userscript file exceeds 16 MiB");
        ByteBuffer bytes;
        u8 chunk[16384];
        while (!file->is_eof()) {
            auto nread_or_error = file->read_some(chunk);
            if (nread_or_error.is_error()) {
                if (nread_or_error.error().is_errno() && nread_or_error.error().code() == EINTR)
                    continue;
                return Error::from_string_literal("Cannot read userscript file");
            }
            auto slice = nread_or_error.value();
            if (slice.is_empty())
                break;
            if (bytes.size() + slice.size() > max_file_bytes)
                return Error::from_string_literal("Cannot read userscript file");
            TRY(bytes.try_append(slice));
        }
        auto root = TRY(JsonValue::from_string(StringView { bytes.bytes() }));
        if (!root.is_object() || root.as_object().get_integer<int>("version"sv) != 1)
            return Error::from_string_literal("Unsupported userscript file version");
        auto items = root.as_object().get_array("items"sv);
        if (!items.has_value())
            return Error::from_string_literal("Missing userscripts");
        TRY(validate(*items));
        m_items = *items;
        ++m_revision;
        return {};
    }

    // Ordinary editing cannot authorize local-file access. Only the separate
    // permission operation grants it; code/dependency changes revoke it.
    ErrorOr<JsonArray> prepare_from_editor(JsonArray items, u64 expected_revision)
    {
        if (expected_revision != m_revision)
            return Error::from_string_literal("Userscript registry changed; reload before saving");
        // Dependency bodies are native-owned. Never accept executable cache data
        // supplied by the editor; restore it only for unchanged installed code.
        for (auto& item : items.values()) {
            if (!item.is_object())
                return Error::from_string_literal("Invalid userscript record");
            item.as_object().remove("requiredSources"sv);
            item.as_object().remove("cachedResources"sv);
        }
        TRY(validate(items));
        for (auto& item : items.values()) {
            if (!item.is_object())
                return Error::from_string_literal("Invalid userscript record");
            auto& record = item.as_object();
            bool granted = false;
            for (auto const& previous : m_items.values()) {
                auto const& old = previous.as_object();
                if (old.get_string("id"sv) == record.get_string("id"sv)
                    && old.get_string("source"sv) == record.get_string("source"sv)
                    && old.get_string("dependencyRevision"sv) == record.get_string("dependencyRevision"sv)
                    && old.get("metadata"sv)->serialized() == record.get("metadata"sv).value_or(JsonValue {}).serialized()) {
                    granted = old.get_bool("fileAccessGranted"sv).value_or(false);
                    if (auto cache = old.get("requiredSources"sv); cache.has_value())
                        record.set("requiredSources"sv, *cache);
                    if (auto cache = old.get("cachedResources"sv); cache.has_value())
                        record.set("cachedResources"sv, *cache);
                    break;
                }
            }
            record.set("fileAccessGranted"sv, granted);
        }
        return items;
    }

    ErrorOr<void> set_file_access(StringView id, bool granted, u64 expected_revision)
    {
        if (expected_revision != m_revision)
            return Error::from_string_literal("Userscript registry changed; reload before changing permissions");
        auto items = m_items;
        for (auto& item : items.values()) {
            auto& record = item.as_object();
            if (record.get_string("id"sv) != id) continue;
            if (record.get_bool("fileAccessGranted"sv) == granted) return {};
            record.set("fileAccessGranted"sv, granted);
            return replace(move(items), expected_revision);
        }
        return Error::from_string_literal("Userscript no longer exists");
    }

    ErrorOr<void> replace_from_editor(JsonArray items, u64 expected_revision)
    {
        return replace(TRY(prepare_from_editor(move(items), expected_revision)), expected_revision);
    }

    ErrorOr<void> replace(JsonArray items, u64 expected_revision)
    {
        if (expected_revision != m_revision)
            return Error::from_string_literal("Userscript registry changed; reload before saving");
        TRY(validate(items));
        JsonObject root;
        root.set("version"sv, 1);
        root.set("items"sv, items);
        auto data = JsonValue(move(root)).serialized();
        if (data.bytes().size() > max_file_bytes)
            return Error::from_string_literal("Userscript file exceeds 16 MiB");
        auto path_view = m_path.bytes_as_string_view();
        if (path_view.is_empty() || path_view.ends_with('/'))
            return Error::from_string_literal("Cannot save userscripts");
        if (auto existing = Core::System::lstat(path_view); !existing.is_error() && S_ISDIR(existing.value().st_mode))
            return Error::from_string_literal("Cannot save userscripts");
        LexicalPath lexical_path { ByteString(path_view) };
        if (Core::Directory::create(ByteString(lexical_path.dirname()), Core::Directory::CreateDirectories::Yes).is_error())
            return Error::from_string_literal("Cannot create userscript directory");
        auto temp_template = ByteString::formatted("{}/.{}.XXXXXX", lexical_path.dirname(), lexical_path.basename());
        Vector<char> pattern;
        TRY(pattern.try_ensure_capacity(temp_template.length() + 1));
        pattern.append(temp_template.characters(), temp_template.length());
        pattern.append('\0');
        auto fd_or_error = Core::System::mkstemp(pattern.span());
        if (fd_or_error.is_error())
            return Error::from_string_literal("Cannot save userscripts");
        int fd = fd_or_error.release_value();
        StringView temp_path { pattern.data(), temp_template.length() };
        bool committed = false;
        ScopeGuard cleanup_temp = [&] {
            if (!committed)
                (void)Core::System::unlink(temp_path);
        };
        (void)Core::System::set_close_on_exec(fd, true);
        auto file_or_error = Core::File::adopt_fd(fd, Core::File::OpenMode::Write);
        if (file_or_error.is_error()) {
            (void)Core::System::close(fd);
            return Error::from_string_literal("Cannot save userscripts");
        }
        auto file = file_or_error.release_value();
        if (Core::System::fchmod(file->fd(), 0600).is_error())
            return Error::from_string_literal("Cannot set userscript file permissions");
        if (file->write_until_depleted(data.bytes()).is_error())
            return Error::from_string_literal("Cannot write userscripts");
        if (::fsync(file->fd()) < 0 && errno != EINVAL)
            return Error::from_string_literal("Cannot commit userscripts");
        file->close();
        if (Core::System::rename(temp_path, path_view).is_error())
            return Error::from_string_literal("Cannot commit userscripts");
        committed = true;
        m_items = move(items);
        ++m_revision;
        return {};
    }

private:
    static ErrorOr<void> validate(JsonArray const& items)
    {
        Web::DerpBirdScriptRegistry registry;
        return registry.replace(JsonValue { items });
    }

    static constexpr size_t max_file_bytes = 16 * 1024 * 1024;
    String m_path;
    JsonArray m_items;
    u64 m_revision { 0 };
};

}
