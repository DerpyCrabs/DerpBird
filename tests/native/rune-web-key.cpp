#include "RuneWebKey.h"
#include <cstdio>
#include <cstdlib>
#include <linux/input-event-codes.h>
#include <xkbcommon/xkbcommon-keysyms.h>

namespace {

using namespace Web::UIEvents;
using Ladybird::RuneInput;
using Ladybird::rune_web_key;

struct Expected {
    Web::KeyEvent::Type type;
    KeyCode key;
    KeyModifier modifiers;
    u32 code_point;
    bool repeat;
    bool should_insert_text;
    KeyCode physical_key;
    KeyCode unmodified_key;
};

void check_case(char const* name, Web::KeyEvent const& actual, Expected const& expected)
{
    if (actual.type != expected.type
        || actual.key != expected.key
        || actual.modifiers != expected.modifiers
        || actual.code_point != expected.code_point
        || actual.repeat != expected.repeat
        || actual.should_insert_text != expected.should_insert_text
        || actual.physical_key != expected.physical_key
        || actual.unmodified_key != expected.unmodified_key) {
        std::fprintf(stderr,
            "FAIL %s:\n"
            "  type=%u (expected %u)\n"
            "  key=0x%x (expected 0x%x)\n"
            "  modifiers=0x%x (expected 0x%x)\n"
            "  code_point=0x%x (expected 0x%x)\n"
            "  repeat=%d (expected %d)\n"
            "  should_insert_text=%d (expected %d)\n"
            "  physical_key=0x%x (expected 0x%x)\n"
            "  unmodified_key=0x%x (expected 0x%x)\n",
            name,
            static_cast<unsigned>(actual.type), static_cast<unsigned>(expected.type),
            static_cast<unsigned>(actual.key), static_cast<unsigned>(expected.key),
            static_cast<unsigned>(actual.modifiers), static_cast<unsigned>(expected.modifiers),
            actual.code_point, expected.code_point,
            actual.repeat ? 1 : 0, expected.repeat ? 1 : 0,
            actual.should_insert_text ? 1 : 0, expected.should_insert_text ? 1 : 0,
            static_cast<unsigned>(actual.physical_key), static_cast<unsigned>(expected.physical_key),
            static_cast<unsigned>(actual.unmodified_key), static_cast<unsigned>(expected.unmodified_key));
        std::exit(EXIT_FAILURE);
    }
}

void test_us_and_ru_text_and_layout()
{
    using Type = Web::KeyEvent::Type;

    // US lowercase letter
    check_case("us_a_down",
        rune_web_key(KEY_A, XKB_KEY_a, true, false, 0u, "a"sv),
        { Type::KeyDown, Key_A, Mod_None, 'a', false, true, Key_A, Key_A });

    // US shifted letter (repeat)
    check_case("us_shift_a_repeat",
        rune_web_key(KEY_A, XKB_KEY_A, true, true, RuneInput::MOD_SHIFT, "A"sv),
        { Type::KeyDown, Key_A, Mod_Shift, 'A', true, true, Key_A, Key_Invalid });

    // US keyup must never insert text even if text is non-empty, and keeps code_point from keysym
    check_case("us_a_up",
        rune_web_key(KEY_A, XKB_KEY_a, false, false, 0u, "a"sv),
        { Type::KeyUp, Key_A, Mod_None, 'a', false, false, Key_A, Key_A });

    // US Shift+1 -> '!', physical Digit1, unmodified unknown
    check_case("us_shift_1",
        rune_web_key(KEY_1, XKB_KEY_exclam, true, false, RuneInput::MOD_SHIFT, "!"sv),
        { Type::KeyDown, Key_ExclamationPoint, Mod_Shift, '!', false, true, Key_1, Key_Invalid });

    // RU Cyrillic 'ф' on KEY_A: key must stay Key_Invalid, physical Key_A, code_point U+0444
    check_case("ru_ef_down",
        rune_web_key(KEY_A, XKB_KEY_Cyrillic_ef, true, false, 0u, "ф"sv),
        { Type::KeyDown, Key_Invalid, Mod_None, 0x0444u, false, true, Key_A, Key_Invalid });

    // RU Cyrillic 'Ф' (Shift+KEY_A)
    check_case("ru_EF_shift",
        rune_web_key(KEY_A, XKB_KEY_Cyrillic_EF, true, false, RuneInput::MOD_SHIFT, "Ф"sv),
        { Type::KeyDown, Key_Invalid, Mod_Shift, 0x0424u, false, true, Key_A, Key_Invalid });

    // RU Cyrillic 'ж' on KEY_SEMICOLON keyup (empty text)
    check_case("ru_zhe_up",
        rune_web_key(KEY_SEMICOLON, XKB_KEY_Cyrillic_zhe, false, false, 0u, ""sv),
        { Type::KeyUp, Key_Invalid, Mod_None, 0x0436u, false, false, Key_Semicolon, Key_Invalid });

    // RU unshifted '.' on KEY_SLASH
    check_case("ru_period_on_slash",
        rune_web_key(KEY_SLASH, XKB_KEY_period, true, false, 0u, "."sv),
        { Type::KeyDown, Key_Period, Mod_None, '.', false, true, Key_Slash, Key_Period });

    // RU shifted ',' on KEY_SLASH: unmodified must be Key_Invalid (not Comma!)
    check_case("ru_comma_on_shift_slash",
        rune_web_key(KEY_SLASH, XKB_KEY_comma, true, false, RuneInput::MOD_SHIFT, ","sv),
        { Type::KeyDown, Key_Comma, Mod_Shift, ',', false, true, Key_Slash, Key_Invalid });

    // RU Shift+6 -> ':' on KEY_6: physical Key_6, unmodified Key_Invalid
    check_case("ru_colon_on_shift_6",
        rune_web_key(KEY_6, XKB_KEY_colon, true, false, RuneInput::MOD_SHIFT, ":"sv),
        { Type::KeyDown, Key_Colon, Mod_Shift, ':', false, true, Key_6, Key_Invalid });

    // RU Ctrl+ф normalized by RuneInput to sym='a' with empty text
    check_case("ru_ctrl_a_normalized",
        rune_web_key(KEY_A, XKB_KEY_a, true, false, RuneInput::MOD_CTRL, ""sv),
        { Type::KeyDown, Key_A, Mod_Ctrl, 'a', false, false, Key_A, Key_Invalid });

    // Space key
    check_case("space_down",
        rune_web_key(KEY_SPACE, XKB_KEY_space, true, false, 0u, " "sv),
        { Type::KeyDown, Key_Space, Mod_None, ' ', false, true, Key_Invalid, Key_Invalid });

    // Composed / non-BMP UTF-8 text (e.g. emoji)
    check_case("emoji_text",
        rune_web_key(0u, XKB_KEY_NoSymbol, true, false, 0u, "\xF0\x9F\x98\x80"sv),
        { Type::KeyDown, Key_Invalid, Mod_None, 0x1F600u, false, true, Key_Invalid, Key_Invalid });
}

void test_special_keys()
{
    using Type = Web::KeyEvent::Type;

    // Enter normalizes '\r' to '\n'
    check_case("enter_down",
        rune_web_key(KEY_ENTER, XKB_KEY_Return, true, false, 0u, ""sv),
        { Type::KeyDown, Key_Return, Mod_None, '\n', false, false, Key_Invalid, Key_Invalid });

    // Tab and Shift+Tab (ISO_Left_Tab)
    check_case("tab_down",
        rune_web_key(KEY_TAB, XKB_KEY_Tab, true, false, 0u, ""sv),
        { Type::KeyDown, Key_Tab, Mod_None, '\t', false, false, Key_Invalid, Key_Invalid });

    check_case("iso_left_tab",
        rune_web_key(KEY_TAB, XKB_KEY_ISO_Left_Tab, true, false, RuneInput::MOD_SHIFT, ""sv),
        { Type::KeyDown, Key_Tab, Mod_Shift, '\t', false, false, Key_Invalid, Key_Invalid });

    check_case("iso_left_tab_without_shift_bit",
        rune_web_key(KEY_TAB, XKB_KEY_ISO_Left_Tab, true, false, 0u, "\t"sv),
        { Type::KeyDown, Key_Tab, Mod_Shift, '\t', false, false, Key_Invalid, Key_Invalid });

    // Escape, Backspace, Delete, Insert
    check_case("escape_down",
        rune_web_key(KEY_ESC, XKB_KEY_Escape, true, false, 0u, ""sv),
        { Type::KeyDown, Key_Escape, Mod_None, 0x1bu, false, false, Key_Invalid, Key_Invalid });

    check_case("backspace_down",
        rune_web_key(KEY_BACKSPACE, XKB_KEY_BackSpace, true, false, 0u, ""sv),
        { Type::KeyDown, Key_Backspace, Mod_None, '\b', false, false, Key_Invalid, Key_Invalid });

    check_case("delete_down",
        rune_web_key(KEY_DELETE, XKB_KEY_Delete, true, false, 0u, ""sv),
        { Type::KeyDown, Key_Delete, Mod_None, 0u, false, false, Key_Invalid, Key_Invalid });

    check_case("insert_down",
        rune_web_key(KEY_INSERT, XKB_KEY_Insert, true, false, 0u, ""sv),
        { Type::KeyDown, Key_Insert, Mod_None, 0u, false, false, Key_Invalid, Key_Invalid });

    // Arrows & navigation
    check_case("arrow_left",
        rune_web_key(KEY_LEFT, XKB_KEY_Left, true, false, 0u, ""sv),
        { Type::KeyDown, Key_Left, Mod_None, 0u, false, false, Key_Invalid, Key_Invalid });
    check_case("arrow_up",
        rune_web_key(KEY_UP, XKB_KEY_Up, true, false, 0u, ""sv),
        { Type::KeyDown, Key_Up, Mod_None, 0u, false, false, Key_Invalid, Key_Invalid });
    check_case("arrow_right",
        rune_web_key(KEY_RIGHT, XKB_KEY_Right, true, false, 0u, ""sv),
        { Type::KeyDown, Key_Right, Mod_None, 0u, false, false, Key_Invalid, Key_Invalid });
    check_case("arrow_down",
        rune_web_key(KEY_DOWN, XKB_KEY_Down, true, false, 0u, ""sv),
        { Type::KeyDown, Key_Down, Mod_None, 0u, false, false, Key_Invalid, Key_Invalid });
    check_case("home_ctrl",
        rune_web_key(KEY_HOME, XKB_KEY_Home, true, false, RuneInput::MOD_CTRL, ""sv),
        { Type::KeyDown, Key_Home, Mod_Ctrl, 0u, false, false, Key_Invalid, Key_Invalid });
    check_case("end_shift",
        rune_web_key(KEY_END, XKB_KEY_End, true, false, RuneInput::MOD_SHIFT, ""sv),
        { Type::KeyDown, Key_End, Mod_Shift, 0u, false, false, Key_Invalid, Key_Invalid });
    check_case("page_up",
        rune_web_key(KEY_PAGEUP, XKB_KEY_Page_Up, true, false, 0u, ""sv),
        { Type::KeyDown, Key_PageUp, Mod_None, 0u, false, false, Key_Invalid, Key_Invalid });
    check_case("page_down",
        rune_web_key(KEY_PAGEDOWN, XKB_KEY_Page_Down, true, false, 0u, ""sv),
        { Type::KeyDown, Key_PageDown, Mod_None, 0u, false, false, Key_Invalid, Key_Invalid });

    // Function keys
    check_case("f1",
        rune_web_key(KEY_F1, XKB_KEY_F1, true, false, 0u, ""sv),
        { Type::KeyDown, Key_F1, Mod_None, 0u, false, false, Key_Invalid, Key_Invalid });
    check_case("f12",
        rune_web_key(KEY_F12, XKB_KEY_F12, true, false, 0u, ""sv),
        { Type::KeyDown, Key_F12, Mod_None, 0u, false, false, Key_Invalid, Key_Invalid });
    check_case("f19",
        rune_web_key(KEY_F19, XKB_KEY_F19, true, false, 0u, ""sv),
        { Type::KeyDown, Key_F19, Mod_None, 0u, false, false, Key_Invalid, Key_Invalid });
}

void test_modifiers_and_modifier_keys()
{
    using Type = Web::KeyEvent::Type;

    // Modifier bit mapping: RuneInput (Shift=1, Ctrl=2, Alt=4, Meta=8) -> LibWeb (Alt=1, Ctrl=2, Shift=4, Super=8)
    check_case("all_mods_mapping",
        rune_web_key(KEY_K, XKB_KEY_k, true, false,
            RuneInput::MOD_SHIFT | RuneInput::MOD_CTRL | RuneInput::MOD_ALT | RuneInput::MOD_META, ""sv),
        { Type::KeyDown, Key_K, Mod_Shift | Mod_Ctrl | Mod_Alt | Mod_Super, 'k', false, false, Key_K, Key_Invalid });

    // Left / Right modifier keys
    check_case("left_shift",
        rune_web_key(KEY_LEFTSHIFT, XKB_KEY_Shift_L, true, false, 0u, ""sv),
        { Type::KeyDown, Key_LeftShift, Mod_None, 0u, false, false, Key_Invalid, Key_Invalid });
    check_case("right_shift",
        rune_web_key(KEY_RIGHTSHIFT, XKB_KEY_Shift_R, true, false, RuneInput::MOD_SHIFT, ""sv),
        { Type::KeyDown, Key_RightShift, Mod_Shift, 0u, false, false, Key_Invalid, Key_Invalid });
    check_case("left_ctrl",
        rune_web_key(KEY_LEFTCTRL, XKB_KEY_Control_L, true, false, 0u, ""sv),
        { Type::KeyDown, Key_LeftControl, Mod_None, 0u, false, false, Key_Invalid, Key_Invalid });
    check_case("right_ctrl",
        rune_web_key(KEY_RIGHTCTRL, XKB_KEY_Control_R, false, false, RuneInput::MOD_CTRL, ""sv),
        { Type::KeyUp, Key_RightControl, Mod_Ctrl, 0u, false, false, Key_Invalid, Key_Invalid });
    check_case("left_alt",
        rune_web_key(KEY_LEFTALT, XKB_KEY_Alt_L, true, false, 0u, ""sv),
        { Type::KeyDown, Key_LeftAlt, Mod_None, 0u, false, false, Key_Invalid, Key_Invalid });
    check_case("right_alt",
        rune_web_key(KEY_RIGHTALT, XKB_KEY_Alt_R, true, false, 0u, ""sv),
        { Type::KeyDown, Key_RightAlt, Mod_None, 0u, false, false, Key_Invalid, Key_Invalid });
    check_case("shift_left_alt_meta_sym",
        rune_web_key(KEY_LEFTALT, XKB_KEY_Meta_L, true, false, RuneInput::MOD_SHIFT, ""sv),
        { Type::KeyDown, Key_LeftAlt, Mod_Shift, 0u, false, false, Key_Invalid, Key_Invalid });
    check_case("altgr",
        rune_web_key(KEY_RIGHTALT, XKB_KEY_ISO_Level3_Shift, true, false, 0u, ""sv),
        { Type::KeyDown, Key_AltGr, Mod_None, 0u, false, false, Key_Invalid, Key_Invalid });
    check_case("left_super",
        rune_web_key(KEY_LEFTMETA, XKB_KEY_Super_L, true, false, 0u, ""sv),
        { Type::KeyDown, Key_LeftSuper, Mod_None, 0u, false, false, Key_Invalid, Key_Invalid });
    check_case("right_super",
        rune_web_key(KEY_RIGHTMETA, XKB_KEY_Super_R, true, false, RuneInput::MOD_META, ""sv),
        { Type::KeyDown, Key_RightSuper, Mod_Super, 0u, false, false, Key_Invalid, Key_Invalid });
    check_case("numlock_not_keypad",
        rune_web_key(KEY_NUMLOCK, XKB_KEY_Num_Lock, true, false, 0u, ""sv),
        { Type::KeyDown, Key_NumLock, Mod_None, 0u, false, false, Key_Invalid, Key_Invalid });
}

void test_keypad()
{
    using Type = Web::KeyEvent::Type;

    // Keypad digits & operators (NumLock on)
    check_case("kp_5",
        rune_web_key(KEY_KP5, XKB_KEY_KP_5, true, false, 0u, "5"sv),
        { Type::KeyDown, Key_5, Mod_Keypad, '5', false, true, Key_Invalid, Key_Invalid });
    check_case("kp_add",
        rune_web_key(KEY_KPPLUS, XKB_KEY_KP_Add, true, false, 0u, "+"sv),
        { Type::KeyDown, Key_Plus, Mod_Keypad, '+', false, true, Key_Invalid, Key_Invalid });
    check_case("kp_decimal",
        rune_web_key(KEY_KPDOT, XKB_KEY_KP_Decimal, true, false, 0u, "."sv),
        { Type::KeyDown, Key_Period, Mod_Keypad, '.', false, true, Key_Invalid, Key_Invalid });
    check_case("kp_enter",
        rune_web_key(KEY_KPENTER, XKB_KEY_KP_Enter, true, false, 0u, ""sv),
        { Type::KeyDown, Key_Return, Mod_Keypad, '\n', false, false, Key_Invalid, Key_Invalid });

    // Keypad navigation (NumLock off)
    check_case("kp_left",
        rune_web_key(KEY_KP4, XKB_KEY_KP_Left, true, false, RuneInput::MOD_SHIFT, ""sv),
        { Type::KeyDown, Key_Left, Mod_Keypad | Mod_Shift, 0u, false, false, Key_Invalid, Key_Invalid });
    check_case("kp_delete",
        rune_web_key(KEY_KPDOT, XKB_KEY_KP_Delete, true, false, 0u, ""sv),
        { Type::KeyDown, Key_Delete, Mod_Keypad, 0u, false, false, Key_Invalid, Key_Invalid });
}

}

int main()
{
    test_us_and_ru_text_and_layout();
    test_special_keys();
    test_modifiers_and_modifier_keys();
    test_keypad();
    std::puts("RuneWebKey checks passed");
    return 0;
}
