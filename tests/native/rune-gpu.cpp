#include <algorithm>
#include <cassert>
#include <cstdint>
#include <string_view>
#include <thread>
#include <chrono>
#include <vulkan/vulkan.h>

extern "C" {
#include "derpbird_ui.h"
}

// Exercise the browser's exported UI without starting Qt or a compositor.
// Loading the Vulkan loader alone does not establish that Rune drew a frame.
static unsigned submissions;
static bool fail_next_submit;
extern "C" VkResult __real_vkQueueSubmit(VkQueue, uint32_t, VkSubmitInfo const*, VkFence);
extern "C" VkResult __wrap_vkQueueSubmit(VkQueue queue, uint32_t count, VkSubmitInfo const* info, VkFence fence)
{
    if (fail_next_submit) {
        fail_next_submit = false;
        return VK_ERROR_OUT_OF_DEVICE_MEMORY;
    }
    auto result = __real_vkQueueSubmit(queue, count, info, fence);
    if (result == VK_SUCCESS)
        submissions += count;
    return result;
}

static void check_frame(uint8_t* host, uint32_t width, uint32_t height)
{
    auto before = submissions;
    assert(derpbird_ui_update(host));
    assert(submissions > before);
    uint32_t w = 0, h = 0;
    auto* pixels = derpbird_ui_pixels(host, &w, &h);
    assert(pixels && w == width && h == height);
    assert(std::any_of(pixels, pixels + w * h, [=](auto pixel) { return pixel != pixels[0]; }));
}

static void check_copy_without_paint()
{
    auto* host = derpbird_ui_create(0, 960, 640, 1);
    assert(host);
    constexpr std::string_view snapshot = R"({"version":1,"revision":1,"activeTabId":"1","tabs":[{"id":"1","url":"https://example.test/Notes","title":"Notes"}]})";
    assert(derpbird_ui_push_json(host, 0, reinterpret_cast<uint8_t const*>(snapshot.data()), snapshot.size()) == 0);
    check_frame(host, 960, 640);
    derpbird_ui_focus_changed(host, 1);
    derpbird_ui_push_json(host, 12, nullptr, 0);
    derpbird_ui_update(host);
    // Finish the address focus transition before measuring Copy.
    std::this_thread::sleep_for(std::chrono::milliseconds(300));
    derpbird_ui_tick(host);
    derpbird_ui_update(host);
    auto sym = derpbird_ui_editor_shortcut(46, 0x06d3, 2);
    assert(sym == 'c');
    auto before = submissions;
    derpbird_ui_key(host, 46, sym, 1, 0, 2, nullptr, 0);
    derpbird_ui_update(host);
    UiFrameInfo info {};
    derpbird_ui_info(host, &info);
    assert(info.has_clipboard);
    size_t size = 0;
    auto* text = derpbird_ui_clipboard_ptr(host, &size);
    assert(text && std::string_view(reinterpret_cast<char const*>(text), size) == "https://example.test/Notes");
    assert(before == submissions);

    // Preedit must not navigate. A commit replaces the selected URL exactly once.
    assert(info.ime_enabled);
    constexpr std::string_view preedit = "ねこ";
    constexpr std::string_view commit = "猫";
    derpbird_ui_ime_preedit(host, reinterpret_cast<uint8_t const*>(preedit.data()), preedit.size(), 6, 6);
    check_frame(host, 960, 640);
    derpbird_ui_ime_preedit(host, nullptr, 0, -1, -1);
    derpbird_ui_ime_commit(host, reinterpret_cast<uint8_t const*>(commit.data()), commit.size());
    check_frame(host, 960, 640);
    derpbird_ui_key(host, 30, 'a', 1, 0, 2, nullptr, 0);
    derpbird_ui_key(host, 46, 'c', 1, 0, 2, nullptr, 0);
    derpbird_ui_update(host);
    text = derpbird_ui_clipboard_ptr(host, &size);
    assert(text && std::string_view(reinterpret_cast<char const*>(text), size) == commit);
    derpbird_ui_destroy(host);
}

static void check_selection_preview()
{
    auto* host = derpbird_ui_create(0, 960, 640, 1);
    assert(host);
    constexpr std::string_view snapshot = R"({"version":1,"revision":1,"activeTabId":"1","tabs":[{"id":"1","url":"https://example.test/Notes","title":"Notes"}],"pageCapture":{"id":"capture-1","tabId":"1","x":0,"y":64,"width":960,"height":576,"minSelectionSize":8}})";
    derpbird_ui_focus_changed(host, 1);
    assert(derpbird_ui_push_json(host, 0, reinterpret_cast<uint8_t const*>(snapshot.data()), snapshot.size()) == 0);
    check_frame(host, 960, 640);
    uint32_t w, h;
    assert(derpbird_ui_pixels(host, &w, &h)[330 * 960 + 400]);
    derpbird_ui_pointer_button(host, 300, 240, 0, 1, 0);
    derpbird_ui_update(host);
    derpbird_ui_pointer_move(host, 600, 440, 0);
    check_frame(host, 960, 640);
    assert(!derpbird_ui_pixels(host, &w, &h)[330 * 960 + 400]);
    derpbird_ui_destroy(host);
}

static void check_passkey_dialogs()
{
    auto* host = derpbird_ui_create(0, 960, 640, 1);
    assert(host);
    derpbird_ui_focus_changed(host, 1);
    auto show = [&](std::string_view snapshot) {
        assert(derpbird_ui_push_json(host, 0, reinterpret_cast<uint8_t const*>(snapshot.data()), snapshot.size()) == 0);
        check_frame(host, 960, 640);
        derpbird_ui_commands_clear(host);
    };
    auto key = [&](unsigned code, unsigned sym, std::string_view text = {}) {
        derpbird_ui_key(host, code, sym, 1, 0, 0, reinterpret_cast<uint8_t const*>(text.data()), text.size());
        derpbird_ui_update(host);
        derpbird_ui_key(host, code, sym, 0, 0, 0, nullptr, 0);
        derpbird_ui_update(host);
    };
    auto commands = [&]() {
        size_t length = 0;
        auto* data = derpbird_ui_commands_ptr(host, &length);
        return length ? std::string_view(reinterpret_cast<char const*>(data), length) : std::string_view {};
    };
    show(R"({"version":1,"revision":1,"activeTabId":"1","tabs":[{"id":"1","url":"https://example.test/"}],"dialog":{"id":"a","kind":"passkey-choice","title":"Sign in to example.test","message":"Choose a passkey to sign in.","accounts":[{"id":"0","username":"First account"},{"id":"1","username":"Second account"}]}})");
    key(108, 0xff54);
    key(28, 0xff0d);
    assert(commands().find(R"("value":"1")") != std::string_view::npos);
    show(R"({"version":1,"revision":2,"activeTabId":"1","tabs":[{"id":"1","url":"https://example.test/"}],"dialog":{"id":"b","kind":"passkey-touch","title":"Sign in to example.test","message":"Connect your security key and touch it to continue."}})");
    key(28, 0xff0d);
    assert(commands().empty());
    key(1, 0xff1b);
    assert(commands().find(R"("accepted":false)") != std::string_view::npos);
    show(R"({"version":1,"revision":3,"activeTabId":"1","tabs":[{"id":"1","url":"https://example.test/"}],"dialog":{"id":"c","kind":"passkey-new-pin","title":"Choose a passkey PIN","message":"Use at least 6 characters. You’ll need this PIN for passkeys saved in DerpBird. If you forget it, you’ll lose access to them.","pinMinimum":6}})");
    for (int i = 0; i < 6; ++i)
        key(30, 'a', "a");
    key(15, 0xff09);
    for (int i = 0; i < 6; ++i)
        key(30, 'a', "a");
    key(28, 0xff0d);
    assert(commands().find(R"("value":"aaaaaa")") != std::string_view::npos);
    assert(commands().find(R"("confirm":"aaaaaa")") != std::string_view::npos);
    derpbird_ui_destroy(host);
}

int main()
{
    check_passkey_dialogs();
    check_selection_preview();
    check_copy_without_paint();
    for (auto kind : { 0u, 1u, 2u }) {
        auto* host = derpbird_ui_create(kind, 960, 640, 1);
        assert(host);
        check_frame(host, 960, 640);
        derpbird_ui_request_capture(host);
        assert(!derpbird_ui_capture_ready(host));
        check_frame(host, 960, 640);
        assert(derpbird_ui_capture_ready(host));
        derpbird_ui_request_capture(host);
        derpbird_ui_resize(host, 800, 600, 1.25f);
        fail_next_submit = true;
        assert(!derpbird_ui_update(host));
        assert(!fail_next_submit);
        assert(!derpbird_ui_capture_ready(host));
        UiFrameInfo info {};
        derpbird_ui_info(host, &info);
        assert(info.next_timer_ms >= 0);
        uint32_t w = 0, h = 0;
        assert(derpbird_ui_pixels(host, &w, &h) && w == 960 && h == 640);
        derpbird_ui_tick(host);
        check_frame(host, 1000, 750);
        derpbird_ui_destroy(host);
    }
}
