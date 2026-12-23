#include <DerpBirdStyleStore.h>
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
        auto tmpl = (base / "derpbird-style-store-XXXXXX").string();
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
    TemporaryDirectory temporary;
    auto path = temporary.child("profile/styles.json"sv);
    Ladybird::DerpBirdStyleStore store(path);
    MUST(store.load());
    VERIFY(store.items().is_empty());
    VERIFY(store.revision() == 0);
    auto data = MUST(JsonValue::from_string(R"([{"id":"one","name":"Example","enabled":true,"source":"body{}","usercss":{"values":{"accent":"#abcdef","size":16}},"sections":[{"conditions":[{"type":"domain","value":"example.com"}],"css":"body{}"}]}])"sv));
    data.as_array().values()[0].as_object().set("imports"sv, MUST(JsonValue::from_string(R"({"https://styles.example/library.less":{"url":"https://cdn.example/library.less","source":"@accent: #abcdef;"}})"sv)));
    auto& persisted_section = data.as_array().values()[0].as_object().get_array("sections"sv)->values()[0].as_object();
    persisted_section.set("conditionGroups"sv, MUST(JsonValue::from_string(R"([[{"type":"url-prefix","value":"https://example.com/private/"}]])"sv)));
    MUST(store.replace(data.as_array()));
    VERIFY(store.revision() == 1);
    VERIFY(store.enabled_sections().size() == 1);
    VERIFY(store.enabled_sections().at(0).as_object().get_string("sourceId"sv) == "one"sv);
    VERIFY(!store.items().at(0).as_object().get_array("sections"sv)->at(0).as_object().has("sourceId"sv));
    auto owned = make<Ladybird::DerpBirdStyleStore>(path);
    auto& reopened = *owned;
    MUST(reopened.load());
    VERIFY(JsonValue(reopened.items()).serialized() == data.serialized());
    auto original = read_all(path);
    auto duplicate = data.as_array();
    duplicate.must_append(data.as_array().at(0));
    VERIFY(store.replace(move(duplicate)).is_error());
    VERIFY(store.revision() == 1);
    VERIFY(read_all(path) == original);
    VERIFY(store.items().size() == 1);
    auto invalid_config = data.as_array();
    invalid_config.values()[0].as_object().set("usercss"sv, MUST(JsonValue::from_string(R"({"values":{"accent":false}})"sv)));
    VERIFY(store.replace(move(invalid_config)).is_error());
    VERIFY(store.revision() == 1);

    auto invalid_import = data.as_array();
    invalid_import.values()[0].as_object().set("imports"sv, MUST(JsonValue::from_string(R"({"file:///etc/passwd":{"url":"file:///etc/passwd","source":"not a remote dependency"}})"sv)));
    VERIFY(store.replace(move(invalid_import)).is_error());
    VERIFY(store.revision() == 1);

    JsonArray disabled;
    auto disabled_item = data.as_array().at(0).as_object();
    disabled_item.set("enabled"sv, false);
    disabled.must_append(move(disabled_item));
    MUST(store.replace(move(disabled)));
    VERIFY(store.revision() == 2);
    VERIFY(store.enabled_sections().is_empty());
    // Failed loading leaves the last known good in-memory state intact.
    {
        auto file = MUST(Core::File::open(path.bytes_as_string_view(), Core::File::OpenMode::Write | Core::File::OpenMode::Truncate));
        MUST(file->write_until_depleted("{broken"sv.bytes()));
    }
    VERIFY(store.load().is_error());
    VERIFY(store.items().size() == 1);
    VERIFY(store.enabled_sections().is_empty());
    // An unwritable destination must not publish an in-memory update.
    Ladybird::DerpBirdStyleStore impossible(temporary.root());
    VERIFY(impossible.replace(data.as_array()).is_error());
    VERIFY(impossible.items().is_empty());
    MUST(store.replace(JsonArray {}));
    MUST(reopened.load());
    VERIFY(reopened.items().is_empty());
    std::puts("User style persistence checks passed");
}
