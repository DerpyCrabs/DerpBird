#include <DerpBirdPageSources.h>
#include <DerpBirdScriptStore.h>
#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <string>

namespace {

struct TemporaryDirectory {
    std::string path;

    TemporaryDirectory()
    {
        std::error_code ec;
        auto base = std::filesystem::temp_directory_path(ec);
        VERIFY(!ec);
        auto tmpl = (base / "derpbird-script-store-XXXXXX").string();
        auto* created = ::mkdtemp(tmpl.data());
        VERIFY(created != nullptr);
        path = created;
    }

    ~TemporaryDirectory()
    {
        std::error_code ec;
        std::filesystem::remove_all(path, ec);
    }

    String root() const
    {
        return MUST(String::from_utf8(StringView { path.data(), path.size() }));
    }

    String child(StringView name) const
    {
        return MUST(String::formatted("{}/{}", StringView { path.data(), path.size() }, name));
    }
};

ByteBuffer read_all(String const& file_path)
{
    auto file = MUST(Core::File::open(file_path.bytes_as_string_view(), Core::File::OpenMode::Read));
    return MUST(file->read_until_eof());
}

}

int main()
{
    TemporaryDirectory directory;
    auto path = directory.child("profile/userscripts.json"sv);
    Ladybird::DerpBirdScriptStore store(path);
    MUST(store.load());
    VERIFY(store.revision() == 0);
    auto data = MUST(JsonValue::from_string(R"JSON([{
        "id":"one","name":"Example","enabled":true,"fileAccessGranted":false,
        "source":"document.title='userscript';",
        "metadata":{"runAt":"document-end","grantNone":false,"noFrames":true,
        "matches":["https://example.com/*"],"includes":[],"excludeMatches":[],"excludes":[],
        "grants":[],"requires":[],"connects":[],"resources":[]}
    }])JSON"sv));
    MUST(store.replace(data.as_array(), 0));
    VERIFY(store.revision() == 1);
    Ladybird::DerpBirdScriptStore reopened(path);
    MUST(reopened.load());
    VERIFY(JsonValue(reopened.items()).serialized() == data.serialized());
    auto original = read_all(path);
    auto file_stat = MUST(Core::System::stat(path.bytes_as_string_view()));
    VERIFY((file_stat.st_mode & (S_IRGRP | S_IROTH | S_IWGRP | S_IWOTH)) == 0);
    VERIFY(store.replace(JsonArray {}, 0).is_error());
    auto duplicates = data.as_array();
    duplicates.must_append(data.as_array().at(0));
    VERIFY(store.replace(move(duplicates), 1).is_error());
    VERIFY(store.revision() == 1 && store.items().size() == 1);
    VERIFY(read_all(path) == original);
    {
        auto file = MUST(Core::File::open(path.bytes_as_string_view(), Core::File::OpenMode::Write | Core::File::OpenMode::Truncate));
        MUST(file->write_until_depleted("{broken"sv.bytes()));
    }
    VERIFY(store.load().is_error());
    VERIFY(store.revision() == 1 && store.items().size() == 1);
    Ladybird::DerpBirdScriptStore impossible(directory.root());
    VERIFY(impossible.replace(data.as_array(), 0).is_error());
    VERIFY(impossible.items().is_empty() && impossible.revision() == 0);
    MUST(store.replace(JsonArray {}, 1));
    MUST(reopened.load());
    VERIFY(reopened.items().is_empty());
    Ladybird::DerpBirdScriptStore permissions(directory.child("permissions.json"sv));
    auto requested = data.as_array();
    requested.values()[0].as_object().set("fileAccessGranted"sv, true);
    MUST(permissions.replace_from_editor(requested, 0));
    VERIFY(!permissions.items().at(0).as_object().get_bool("fileAccessGranted"sv).value());
    VERIFY(permissions.set_file_access("missing"sv, true, 1).is_error());
    VERIFY(permissions.set_file_access("one"sv, true, 0).is_error());
    MUST(permissions.set_file_access("one"sv, true, 1));
    MUST(permissions.set_file_access("one"sv, true, 2)); // No-op does not advance revision.
    VERIFY(permissions.revision() == 2);
    MUST(permissions.replace_from_editor(requested, 2));
    VERIFY(permissions.items().at(0).as_object().get_bool("fileAccessGranted"sv).value());
    requested.values()[0].as_object().set("source"sv, "document.title='changed';"sv);
    MUST(permissions.replace_from_editor(requested, 3));
    VERIFY(!permissions.items().at(0).as_object().get_bool("fileAccessGranted"sv).value());
    MUST(permissions.replace(requested, 4));
    auto metadata = requested.values()[0].as_object().get_object("metadata"sv).value();
    metadata.set("noFrames"sv, false);
    requested.values()[0].as_object().set("metadata"sv, move(metadata));
    MUST(permissions.replace_from_editor(requested, 5));
    VERIFY(!permissions.items().at(0).as_object().get_bool("fileAccessGranted"sv).value());
    VERIFY(permissions.replace_from_editor(data.as_array(), 4).is_error());
    // Only installed native cache survives editor round-trips. Forged bodies
    // are discarded, changed code revokes its cache, failed CAS is atomic.
    auto cached = data.as_array();
    auto& record = cached.values()[0].as_object();
    auto meta = record.get_object("metadata"sv).value();
    JsonArray required_urls;
    required_urls.must_append("https://example.com/library.js"sv);
    meta.set("requires"sv, move(required_urls));
    record.set("metadata"sv, move(meta));
    auto sources = MUST(JsonValue::from_string(R"JSON([{"url":"https://example.com/library.js","source":"var library = 42;"}])JSON"sv));
    record.set("requiredSources"sv, sources);
    Ladybird::DerpBirdScriptStore dependencies(directory.child("dependencies.json"sv));
    auto forged = MUST(dependencies.prepare_from_editor(cached, 0));
    VERIFY(!forged.at(0).as_object().has("requiredSources"sv));
    MUST(dependencies.replace(cached, 0));
    Ladybird::DerpBirdScriptStore restored(directory.child("dependencies.json"sv));
    MUST(restored.load());
    VERIFY(restored.items().at(0).as_object().get("requiredSources"sv)->serialized() == sources.serialized());
    record.set("requiredSources"sv, JsonArray {});
    auto preserved = MUST(dependencies.prepare_from_editor(cached, 1));
    VERIFY(preserved.at(0).as_object().get("requiredSources"sv)->serialized() == sources.serialized());
    VERIFY(dependencies.replace(cached, 1).is_error()); // incomplete cache
    record.set("dependencyRevision"sv, "new-library-revision"sv);
    auto changed_dependency = MUST(dependencies.prepare_from_editor(cached, 1));
    VERIFY(!changed_dependency.at(0).as_object().has("requiredSources"sv));
    record.remove("dependencyRevision"sv);
    record.set("source"sv, "changed()"sv);
    auto revoked = MUST(dependencies.prepare_from_editor(cached, 1));
    VERIFY(!revoked.at(0).as_object().has("requiredSources"sv));
    VERIFY(dependencies.prepare_from_editor(cached, 0).is_error());
    Ladybird::DerpBirdScriptStore page_scripts(directory.child("page-scripts.json"sv));
    auto matching = data.as_array();
    matching.values()[0].as_object().set("enabled"sv, false);
    auto page_metadata = *matching.at(0).as_object().get_object("metadata"sv);
    JsonArray exclusions; exclusions.must_append("https://example.com/private/*"sv);
    page_metadata.set("excludeMatches"sv, move(exclusions));
    matching.values()[0].as_object().set("metadata"sv, move(page_metadata));
    MUST(page_scripts.replace(matching, 0));
    Ladybird::DerpBirdStyleStore page_styles(directory.child("page-styles.json"sv));
    auto style_items = MUST(JsonValue::from_string(R"([{"id":"style","name":"Site theme","enabled":true,"source":"body{}","sections":[{"css":"body{}","conditions":[{"type":"domain","value":"example.com"}]}]}])"sv));
    MUST(page_styles.replace(style_items.as_array()));
    auto status_for = [&](StringView address) { return MUST(Ladybird::derpbird_page_sources(URL::Parser::basic_parse(address).release_value(), "tab"_string, false, page_styles, page_scripts)); };
    auto status = status_for("https://example.com/watch"sv);
    VERIFY(status.get_array("styles"sv)->size() == 1);
    VERIFY(status.get_array("scripts"sv)->size() == 1);
    VERIFY(status.get_array("scripts"sv)->at(0).as_object().get_bool("enabled"sv) == false);
    VERIFY(status_for("https://example.com/private/account"sv).get_array("scripts"sv)->is_empty());
    VERIFY(status_for("https://unrelated.test/"sv).get_array("styles"sv)->is_empty());
    VERIFY(status_for("https://unrelated.test/"sv).get_array("scripts"sv)->is_empty());
    VERIFY(status_for("about:blank"sv).get_array("styles"sv)->is_empty());
    VERIFY(status_for("about:blank"sv).get_array("scripts"sv)->is_empty());
    std::puts("Userscript persistence checks passed");
}
