#include "RuneExtensionShortcut.h"
#include <AK/Vector.h>
#include <cstdio>
#include <cstdlib>
#include <linux/input-event-codes.h>
#include <xkbcommon/xkbcommon-keysyms.h>

namespace {

using Ladybird::match_extension_shortcut;
using Ladybird::RuneInput;

Vector<String> make_shortcuts(std::initializer_list<StringView> items)
{
    Vector<String> result;
    result.ensure_capacity(items.size());
    for (auto item : items)
        result.unchecked_append(MUST(String::from_utf8(item)));
    return result;
}

void check_match(char const* name, ReadonlySpan<String> shortcuts, u32 evdev, u32 sym, u32 mods, Optional<StringView> expected)
{
    auto actual = match_extension_shortcut(shortcuts, evdev, sym, mods);
    bool ok = false;
    if (!expected.has_value())
        ok = !actual.has_value();
    else
        ok = actual.has_value() && actual->bytes_as_string_view() == *expected;

    if (!ok) {
        auto actual_str = actual.has_value() ? actual->to_byte_string() : ByteString("<none>"sv);
        auto expected_str = expected.has_value() ? ByteString(*expected) : ByteString("<none>"sv);
        std::fprintf(stderr,
            "FAIL %s: evdev=%u sym=0x%x mods=0x%x -> got '%s', expected '%s'\n",
            name,
            evdev,
            sym,
            mods,
            actual_str.characters(),
            expected_str.characters());
        std::exit(EXIT_FAILURE);
    }
}

void test_basic_and_named_keys()
{
    auto shortcuts = make_shortcuts({
        "Alt+Shift+D"sv,
        "Alt+Ctrl+Period"sv,
        "Ctrl+Comma"sv,
        "Alt+Space"sv,
        "Ctrl+PageDown"sv,
        "Ctrl+PageUp"sv,
        "Ctrl+Home"sv,
        "Ctrl+End"sv,
        "Alt+Insert"sv,
        "Alt+Delete"sv,
        "Alt+Up"sv,
        "Alt+Down"sv,
        "Alt+Left"sv,
        "Alt+Right"sv,
        "F9"sv,
        "Shift+F19"sv,
        "Ctrl+F1"sv,
    });

    check_match("empty_list", {}, KEY_D, XKB_KEY_d, RuneInput::MOD_ALT | RuneInput::MOD_SHIFT, {});
    check_match("alt_shift_d_lower", shortcuts, KEY_D, XKB_KEY_d, RuneInput::MOD_ALT | RuneInput::MOD_SHIFT, "Alt+Shift+D"sv);
    check_match("alt_shift_d_upper", shortcuts, KEY_D, XKB_KEY_D, RuneInput::MOD_ALT | RuneInput::MOD_SHIFT, "Alt+Shift+D"sv);
    check_match("alt_ctrl_period", shortcuts, KEY_DOT, XKB_KEY_period, RuneInput::MOD_ALT | RuneInput::MOD_CTRL, "Alt+Ctrl+Period"sv);
    check_match("ctrl_comma", shortcuts, KEY_COMMA, XKB_KEY_comma, RuneInput::MOD_CTRL, "Ctrl+Comma"sv);
    check_match("alt_space", shortcuts, KEY_SPACE, XKB_KEY_space, RuneInput::MOD_ALT, "Alt+Space"sv);
    check_match("ctrl_pagedown", shortcuts, KEY_PAGEDOWN, XKB_KEY_Page_Down, RuneInput::MOD_CTRL, "Ctrl+PageDown"sv);
    check_match("ctrl_kp_pageup", shortcuts, KEY_KP9, XKB_KEY_KP_Page_Up, RuneInput::MOD_CTRL, "Ctrl+PageUp"sv);
    check_match("ctrl_home", shortcuts, KEY_HOME, XKB_KEY_Home, RuneInput::MOD_CTRL, "Ctrl+Home"sv);
    check_match("ctrl_end", shortcuts, KEY_END, XKB_KEY_End, RuneInput::MOD_CTRL, "Ctrl+End"sv);
    check_match("alt_insert", shortcuts, KEY_INSERT, XKB_KEY_Insert, RuneInput::MOD_ALT, "Alt+Insert"sv);
    check_match("alt_delete", shortcuts, KEY_DELETE, XKB_KEY_Delete, RuneInput::MOD_ALT, "Alt+Delete"sv);
    check_match("alt_up", shortcuts, KEY_UP, XKB_KEY_Up, RuneInput::MOD_ALT, "Alt+Up"sv);
    check_match("alt_down", shortcuts, KEY_DOWN, XKB_KEY_Down, RuneInput::MOD_ALT, "Alt+Down"sv);
    check_match("alt_left", shortcuts, KEY_LEFT, XKB_KEY_Left, RuneInput::MOD_ALT, "Alt+Left"sv);
    check_match("alt_right", shortcuts, KEY_RIGHT, XKB_KEY_Right, RuneInput::MOD_ALT, "Alt+Right"sv);
    check_match("bare_f9", shortcuts, KEY_F9, XKB_KEY_F9, 0u, "F9"sv);
    check_match("shift_f19", shortcuts, KEY_F19, XKB_KEY_F19, RuneInput::MOD_SHIFT, "Shift+F19"sv);
    check_match("ctrl_f1", shortcuts, KEY_F1, XKB_KEY_F1, RuneInput::MOD_CTRL, "Ctrl+F1"sv);

    // Exact modifier matching and Linux Meta rejection
    check_match("extra_ctrl_no_match", shortcuts, KEY_D, XKB_KEY_D, RuneInput::MOD_ALT | RuneInput::MOD_CTRL | RuneInput::MOD_SHIFT, {});
    check_match("missing_shift_no_match", shortcuts, KEY_D, XKB_KEY_d, RuneInput::MOD_ALT, {});
    check_match("meta_rejected_letter", shortcuts, KEY_D, XKB_KEY_D, RuneInput::MOD_ALT | RuneInput::MOD_SHIFT | RuneInput::MOD_META, {});
    check_match("meta_rejected_f9", shortcuts, KEY_F9, XKB_KEY_F9, RuneInput::MOD_META, {});
}

void test_digits_and_shifted_punctuation()
{
    auto shortcuts = make_shortcuts({
        "Ctrl+Shift+1"sv,
        "Alt+Ctrl+1"sv,
        "Ctrl+Shift+6"sv,
        "Ctrl+0"sv,
        "Ctrl+5"sv,
        "Ctrl+Shift+Comma"sv,
        "Ctrl+Shift+Period"sv,
        "Alt+Period"sv,
    });

    // US Shift+1 -> '!', AZERTY unshifted 1 -> '&', plain '1' with Shift
    check_match("us_ctrl_shift_1_exclam", shortcuts, KEY_1, XKB_KEY_exclam, RuneInput::MOD_CTRL | RuneInput::MOD_SHIFT, "Ctrl+Shift+1"sv);
    check_match("azerty_alt_ctrl_1_amp", shortcuts, KEY_1, XKB_KEY_ampersand, RuneInput::MOD_CTRL | RuneInput::MOD_ALT, "Alt+Ctrl+1"sv);
    check_match("ctrl_shift_1_digit", shortcuts, KEY_1, XKB_KEY_1, RuneInput::MOD_CTRL | RuneInput::MOD_SHIFT, "Ctrl+Shift+1"sv);
    check_match("ru_ctrl_shift_6_colon", shortcuts, KEY_6, XKB_KEY_colon, RuneInput::MOD_CTRL | RuneInput::MOD_SHIFT, "Ctrl+Shift+6"sv);
    check_match("ctrl_0", shortcuts, KEY_0, XKB_KEY_0, RuneInput::MOD_CTRL, "Ctrl+0"sv);
    check_match("ctrl_kp_5", shortcuts, KEY_KP5, XKB_KEY_KP_5, RuneInput::MOD_CTRL, "Ctrl+5"sv);
    check_match("ctrl_1_unshifted_no_match", shortcuts, KEY_1, XKB_KEY_1, RuneInput::MOD_CTRL, {});

    // Shifted comma/period on US layout ('<' / '>') and RU slash key ('.' / ',')
    check_match("us_ctrl_shift_comma", shortcuts, KEY_COMMA, XKB_KEY_less, RuneInput::MOD_CTRL | RuneInput::MOD_SHIFT, "Ctrl+Shift+Comma"sv);
    check_match("us_ctrl_shift_period", shortcuts, KEY_DOT, XKB_KEY_greater, RuneInput::MOD_CTRL | RuneInput::MOD_SHIFT, "Ctrl+Shift+Period"sv);
    check_match("ru_alt_period_on_slash", shortcuts, KEY_SLASH, XKB_KEY_period, RuneInput::MOD_ALT, "Alt+Period"sv);
    check_match("ru_ctrl_shift_comma_on_slash", shortcuts, KEY_SLASH, XKB_KEY_comma, RuneInput::MOD_CTRL | RuneInput::MOD_SHIFT, "Ctrl+Shift+Comma"sv);
}

void test_ru_ctrl_normalization_and_latin_layouts()
{
    auto shortcuts = make_shortcuts({
        "Ctrl+A"sv,
        "Ctrl+Shift+Y"sv,
        "Alt+Ctrl+D"sv,
        "Ctrl+Comma"sv,
        "Ctrl+Period"sv,
        "Ctrl+O"sv,
        "Ctrl+S"sv,
        "Alt+A"sv,
    });

    // Cyrillic under Ctrl / Ctrl+Shift / Alt+Ctrl normalizes via evdev
    check_match("ru_ctrl_a", shortcuts, KEY_A, XKB_KEY_Cyrillic_ef, RuneInput::MOD_CTRL, "Ctrl+A"sv);
    check_match("ru_ctrl_shift_y", shortcuts, KEY_Y, XKB_KEY_Cyrillic_EN, RuneInput::MOD_CTRL | RuneInput::MOD_SHIFT, "Ctrl+Shift+Y"sv);
    check_match("ru_alt_ctrl_d", shortcuts, KEY_D, XKB_KEY_Cyrillic_ve, RuneInput::MOD_CTRL | RuneInput::MOD_ALT, "Alt+Ctrl+D"sv);
    check_match("ru_ctrl_comma", shortcuts, KEY_COMMA, XKB_KEY_Cyrillic_be, RuneInput::MOD_CTRL, "Ctrl+Comma"sv);
    check_match("ru_ctrl_period", shortcuts, KEY_DOT, XKB_KEY_Cyrillic_yu, RuneInput::MOD_CTRL, "Ctrl+Period"sv);
    check_match("ru_unicode_keysym_ctrl_a", shortcuts, KEY_A, 0x01000444u, RuneInput::MOD_CTRL, "Ctrl+A"sv);

    // Without Ctrl, Cyrillic is not normalized
    check_match("ru_alt_a_not_normalized", shortcuts, KEY_A, XKB_KEY_Cyrillic_ef, RuneInput::MOD_ALT, {});

    // Remapped Latin layout (e.g. Dvorak KEY_S -> 'o') respects active Latin keysym
    check_match("dvorak_ctrl_o_on_key_s", shortcuts, KEY_S, XKB_KEY_o, RuneInput::MOD_CTRL, "Ctrl+O"sv);
}

void test_grammar_and_invalid_entries()
{
    auto shortcuts = make_shortcuts({
        ""sv,
        "A"sv,
        "Shift+A"sv,
        "Ctrl+Tab"sv,
        "Ctrl+Ctrl+A"sv,
        "Meta+Y"sv,
        "MacCtrl+Y"sv,
        "Alt+a"sv,
        "F01"sv,
        "F20"sv,
        "Shift+Alt+X"sv,
        "Command + PageUp"sv,
    });

    check_match("bare_letter_rejected", shortcuts, KEY_A, XKB_KEY_a, 0u, {});
    check_match("shift_only_letter_rejected", shortcuts, KEY_A, XKB_KEY_A, RuneInput::MOD_SHIFT, {});
    check_match("ctrl_tab_rejected", shortcuts, KEY_TAB, XKB_KEY_Tab, RuneInput::MOD_CTRL, {});
    check_match("macctrl_meta_rejected", shortcuts, KEY_Y, XKB_KEY_y, RuneInput::MOD_META, {});
    check_match("macctrl_ctrl_rejected", shortcuts, KEY_Y, XKB_KEY_y, RuneInput::MOD_CTRL, {});
    check_match("f20_rejected", shortcuts, KEY_F20, XKB_KEY_F20, 0u, {});

    // Non-canonical order / Command alias still returns the exact entry string
    check_match("reordered_mods_returns_entry", shortcuts, KEY_X, XKB_KEY_X, RuneInput::MOD_ALT | RuneInput::MOD_SHIFT, "Shift+Alt+X"sv);
    check_match("command_alias_returns_entry", shortcuts, KEY_PAGEUP, XKB_KEY_Page_Up, RuneInput::MOD_CTRL, "Command + PageUp"sv);
}

}

int main()
{
    test_basic_and_named_keys();
    test_digits_and_shifted_punctuation();
    test_ru_ctrl_normalization_and_latin_layouts();
    test_grammar_and_invalid_entries();
    return 0;
}
