#pragma once

#include <AK/Assertions.h>
#include <AK/ByteString.h>
#include <AK/Noncopyable.h>
#include <AK/String.h>
#include <AK/StringView.h>
#include <cstdlib>
#include <filesystem>
#include <string>
#include <string_view>
#include <utility>

class TemporaryDirectory {
    AK_MAKE_NONCOPYABLE(TemporaryDirectory);

public:
    explicit TemporaryDirectory(std::string_view prefix = "derpbird-test-")
    {
        std::error_code ec;
        auto base = std::filesystem::temp_directory_path(ec);
        VERIFY(!ec);
        auto tmpl = (base / (std::string(prefix) + "XXXXXX")).string();
        auto* created = ::mkdtemp(tmpl.data());
        VERIFY(created != nullptr);
        m_path = created;
    }

    static TemporaryDirectory in_directory(std::filesystem::path const& parent, std::string_view prefix = "derpbird-test-")
    {
        std::error_code ec;
        std::filesystem::create_directories(parent, ec);
        VERIFY(!ec);
        auto tmpl = (parent / (std::string(prefix) + "XXXXXX")).string();
        auto* created = ::mkdtemp(tmpl.data());
        VERIFY(created != nullptr);
        return TemporaryDirectory(std::string(created), PrivateTag {});
    }

    TemporaryDirectory(TemporaryDirectory&& other) noexcept
        : m_path(std::exchange(other.m_path, {}))
    {
    }

    TemporaryDirectory& operator=(TemporaryDirectory&& other) noexcept
    {
        if (this != &other) {
            cleanup();
            m_path = std::exchange(other.m_path, {});
        }
        return *this;
    }

    ~TemporaryDirectory()
    {
        cleanup();
    }

    ByteString byte_path() const
    {
        return ByteString(m_path.data(), m_path.size());
    }

    String root() const
    {
        return MUST(String::from_utf8(StringView { m_path.data(), m_path.size() }));
    }

    String child(StringView name) const
    {
        return MUST(String::formatted("{}/{}", StringView { m_path.data(), m_path.size() }, name));
    }

private:
    struct PrivateTag { };

    TemporaryDirectory(std::string path, PrivateTag)
        : m_path(std::move(path))
    {
    }

    void cleanup()
    {
        if (m_path.empty())
            return;
        std::error_code ec;
        std::filesystem::remove_all(m_path, ec);
        m_path.clear();
    }

    std::string m_path;
};
