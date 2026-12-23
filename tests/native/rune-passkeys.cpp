#include "RunePasskeys.h"
#include <AK/ByteBuffer.h>
#include <AK/JsonArray.h>
#include <AK/JsonObject.h>
#include <AK/String.h>
#include <AK/Utf16String.h>
#include <AK/Vector.h>
#include <cstdio>
#include <cstdlib>

namespace {

using Ladybird::RunePasskeys;
using WebView::PasskeyChoiceKind;
using WebView::PasskeyMessage;
using WebView::PhonePromptState;
using WebView::PinPromptReason;
using WebView::SecurityKeyPromptKind;

constexpr u64 expected_qr_key = 0x504153534b455951ULL;
constexpr StringView expected_phone_instruction = "Scan with your phone’s camera, or connect and touch your security key."sv;
constexpr StringView expected_key_instruction = "Connect your security key and touch it to continue."sv;

String str(StringView view)
{
    return MUST(String::from_utf8(view));
}

Utf16String u16(StringView view)
{
    return Utf16String::from_utf8(view);
}

ByteBuffer make_synthetic_qr(u32 side)
{
    auto buffer = MUST(ByteBuffer::create_zeroed(static_cast<size_t>(side) * side));
    for (u32 y = 0; y < side; ++y) {
        for (u32 x = 0; x < side; ++x) {
            bool dark = x == 0 || y == 0 || x == side - 1 || y == side - 1 || ((x * 3 + y * 5) % 4 == 0);
            buffer[y * side + x] = dark ? 1 : 0;
        }
    }
    return buffer;
}

JsonObject make_answer(String const& id, bool accepted, Optional<StringView> value = {}, Optional<StringView> confirm = {}, StringView type = "dialog.answer"sv)
{
    JsonObject object;
    object.set("type"sv, type);
    object.set("id"sv, id);
    object.set("accepted"sv, accepted);
    if (value.has_value())
        object.set("value"sv, *value);
    if (confirm.has_value())
        object.set("confirm"sv, *confirm);
    return object;
}

struct ChoiceRecord {
    u64 view { 0 };
    u64 answer { 0 };
    Optional<u32> choice {};
};

struct PinRecord {
    u64 view { 0 };
    u64 answer { 0 };
    Optional<String> pin {};
};

struct TouchCancelRecord {
    u64 view { 0 };
    u64 answer { 0 };
};

struct UploadRecord {
    u64 key { 0 };
    u32 width { 0 };
    ByteBuffer rgba {};
};

struct Harness {
    RunePasskeys passkeys;
    Vector<ChoiceRecord> choice_answers;
    Vector<PinRecord> pin_answers;
    Vector<TouchCancelRecord> touch_cancels;
    Vector<UploadRecord> uploads;
    Vector<u64> removed_images;
    u32 changes { 0 };
    bool allow_upload { true };

    Harness()
    {
        passkeys.answer_choice = [this](u64 view, u64 answer, Optional<u32> choice) {
            choice_answers.append({ view, answer, choice });
        };
        passkeys.answer_pin = [this](u64 view, u64 answer, Optional<String> pin) {
            pin_answers.append({ view, answer, move(pin) });
        };
        passkeys.cancel_touch = [this](u64 view, u64 answer) {
            touch_cancels.append({ view, answer });
        };
        passkeys.on_change = [this]() {
            ++changes;
        };
        passkeys.upload = [this](u64 key, u32 width, ReadonlyBytes rgba) -> bool {
            if (!allow_upload)
                return false;
            uploads.append({ key, width, MUST(ByteBuffer::copy(rgba)) });
            return true;
        };
        passkeys.remove_image = [this](u64 key) {
            removed_images.append(key);
        };
    }

    Optional<JsonObject> dialog_for(u64 view)
    {
        JsonObject state;
        passkeys.append_local(state, view);
        auto dialog = state.get_object("dialog"sv);
        if (!dialog.has_value())
            return {};
        return *dialog;
    }

    String token_for(u64 view)
    {
        auto dialog = dialog_for(view);
        VERIFY(dialog.has_value());
        auto token = dialog->get_string("id"sv);
        VERIFY(token.has_value() && !token->is_empty());
        return *token;
    }
};

void verify_qr_pixels(UploadRecord const& record, ByteBuffer const& modules, u32 side)
{
    u32 expected_width = (side + 8) * (208 / (side + 8));
    u32 scale = expected_width / (side + 8);
    VERIFY(record.key == expected_qr_key);
    VERIFY(record.width == expected_width);
    VERIFY(record.rgba.size() == static_cast<size_t>(expected_width) * expected_width * 4);

    for (u32 y = 0; y < expected_width; ++y) {
        for (u32 x = 0; x < expected_width; ++x) {
            u32 module_x = x / scale;
            u32 module_y = y / scale;
            bool in_quiet_zone = module_x < 4 || module_x >= side + 4 || module_y < 4 || module_y >= side + 4;
            bool dark = !in_quiet_zone && modules[(module_y - 4) * side + (module_x - 4)] != 0;
            u8 expected_rgb = dark ? 0 : 255;
            auto offset = (static_cast<size_t>(y) * expected_width + x) * 4;
            VERIFY(record.rgba[offset + 0] == expected_rgb);
            VERIFY(record.rgba[offset + 1] == expected_rgb);
            VERIFY(record.rgba[offset + 2] == expected_rgb);
            VERIFY(record.rgba[offset + 3] == 255);
        }
    }
}

void test_choice_and_wrong_ids()
{
    Harness h;
    Vector<Utf16String> options { u16("alice@example.test"sv), u16("bob@example.test"sv) };
    h.passkeys.choice(10, 101, PasskeyChoiceKind::Account, str("example.test"sv), options);

    VERIFY(h.passkeys.active(10));
    VERIFY(!h.passkeys.active(11));
    VERIFY(!h.passkeys.conditional(10));
    VERIFY(h.changes == 1);

    auto dialog = h.dialog_for(10);
    VERIFY(dialog.has_value());
    VERIFY(dialog->get_string("kind"sv) == "passkey-choice"sv);
    VERIFY(dialog->get_string("title"sv) == "Sign in to example.test"sv);
    VERIFY(dialog->get_string("message"sv) == "Choose a passkey to sign in."sv);
    auto accounts = dialog->get_array("accounts"sv);
    VERIFY(accounts.has_value() && accounts->size() == 2);
    VERIFY(accounts->at(0).as_object().get_string("id"sv) == "0"sv);
    VERIFY(accounts->at(0).as_object().get_string("username"sv) == "alice@example.test"sv);
    VERIFY(accounts->at(1).as_object().get_string("id"sv) == "1"sv);
    VERIFY(accounts->at(1).as_object().get_string("username"sv) == "bob@example.test"sv);

    auto token = *dialog->get_string("id"sv);

    // Wrong view, wrong message type, and wrong token must be ignored.
    VERIFY(!h.passkeys.answer(11, make_answer(token, true, "0"sv)));
    VERIFY(!h.passkeys.answer(10, make_answer(token, true, "0"sv, {}, "dialog.other"sv)));
    VERIFY(!h.passkeys.answer(10, make_answer(str("wrong-token"sv), true, "0"sv)));
    VERIFY(h.passkeys.active(10));
    VERIFY(h.choice_answers.is_empty());

    // Invalid choice indices are consumed without resolving or dismissing.
    for (auto bad_value : { ""sv, "abc"sv, "-1"sv, "2"sv, "99999"sv }) {
        VERIFY(h.passkeys.answer(10, make_answer(token, true, bad_value)));
        VERIFY(h.passkeys.active(10));
        VERIFY(h.choice_answers.is_empty());
    }

    // Valid choice resolves and clears the prompt.
    VERIFY(h.passkeys.answer(10, make_answer(token, true, "1"sv)));
    VERIFY(!h.passkeys.active(10));
    VERIFY(h.choice_answers.size() == 1);
    VERIFY(h.choice_answers[0].view == 10);
    VERIFY(h.choice_answers[0].answer == 101);
    VERIFY(h.choice_answers[0].choice == 1u);
    VERIFY(h.changes == 2);

    // Answering again after resolution is rejected.
    VERIFY(!h.passkeys.answer(10, make_answer(token, true, "0"sv)));

    // Verify wording for remaining choice kinds.
    struct ChoiceCase {
        PasskeyChoiceKind kind;
        StringView title;
        StringView message;
    };
    ChoiceCase const cases[] = {
        { PasskeyChoiceKind::Authenticator, "Create a passkey for demo.test"sv, "Choose where to save your passkey."sv },
        { PasskeyChoiceKind::OtherWaysToCreate, "Create a passkey for demo.test"sv, "We couldn’t verify your identity. Choose how to continue."sv },
        { PasskeyChoiceKind::OtherWaysToSignIn, "Sign in to demo.test"sv, "We couldn’t verify your identity. Choose how to continue."sv },
        { PasskeyChoiceKind::PasskeysNotRead, "Sign in to demo.test"sv, "DerpBird couldn’t read your passkeys. Your keyring may be locked."sv },
        { PasskeyChoiceKind::AccountOrSecurityKey, "Sign in to demo.test"sv, "Choose a passkey to sign in."sv },
    };
    u64 answer_id = 200;
    for (auto const& c : cases) {
        h.passkeys.choice(12, answer_id++, c.kind, str("demo.test"sv), options);
        auto d = h.dialog_for(12);
        VERIFY(d.has_value());
        VERIFY(d->get_string("kind"sv) == "passkey-choice"sv);
        VERIFY(d->get_string("title"sv) == c.title);
        VERIFY(d->get_string("message"sv) == c.message);
    }

    // Empty options degrade to passkey-message and cannot be accepted with an index.
    h.choice_answers.clear();
    h.passkeys.choice(13, 300, PasskeyChoiceKind::Account, str("empty.test"sv), {});
    auto empty_dialog = h.dialog_for(13);
    VERIFY(empty_dialog.has_value());
    VERIFY(empty_dialog->get_string("kind"sv) == "passkey-message"sv);
    VERIFY(empty_dialog->get_string("message"sv) == "No passkey is available in DerpBird. Sign in another way and then create a passkey here."sv);
    VERIFY(empty_dialog->get_array("accounts"sv)->is_empty());
    auto empty_token = *empty_dialog->get_string("id"sv);
    VERIFY(h.passkeys.answer(13, make_answer(empty_token, true, "0"sv)));
    VERIFY(h.passkeys.active(13));
    VERIFY(h.choice_answers.is_empty());
    VERIFY(h.passkeys.answer(13, make_answer(empty_token, false)));
    VERIFY(!h.passkeys.active(13));
    VERIFY(h.choice_answers.size() == 1);
    VERIFY(!h.choice_answers[0].choice.has_value());
}

void test_conditional_typing()
{
    Harness h;
    Vector<Utf16String> options { u16("carol@login.test"sv) };
    h.passkeys.choice(20, 201, PasskeyChoiceKind::AccountForFormControl, str("login.test"sv), options);

    VERIFY(h.passkeys.active(20));
    VERIFY(h.passkeys.conditional(20));
    VERIFY(!h.passkeys.conditional(21));

    auto dialog = h.dialog_for(20);
    VERIFY(dialog.has_value());
    VERIFY(dialog->get_string("kind"sv) == "passkey-inline"sv);
    auto token = *dialog->get_string("id"sv);

    // Empty AccountForFormControl is not conditional.
    h.passkeys.choice(22, 202, PasskeyChoiceKind::AccountForFormControl, str("login.test"sv), {});
    VERIFY(h.passkeys.active(22));
    VERIFY(!h.passkeys.conditional(22));
    VERIFY(h.dialog_for(22)->get_string("kind"sv) == "passkey-message"sv);

    // Accepting clears conditional state.
    VERIFY(h.passkeys.answer(20, make_answer(token, true, "0"sv)));
    VERIFY(!h.passkeys.active(20));
    VERIFY(!h.passkeys.conditional(20));
    VERIFY(h.choice_answers.size() == 1 && h.choice_answers[0].choice == 0u);

    // Dismissing conditional prompt clears conditional state and cancels choice.
    h.passkeys.choice(20, 203, PasskeyChoiceKind::AccountForFormControl, str("login.test"sv), options);
    VERIFY(h.passkeys.conditional(20));
    h.passkeys.dismiss(20);
    VERIFY(!h.passkeys.active(20));
    VERIFY(!h.passkeys.conditional(20));
    VERIFY(h.choice_answers.size() == 2);
    VERIFY(h.choice_answers[1].answer == 203 && !h.choice_answers[1].choice.has_value());
}

void test_messages()
{
    Harness h;
    struct MessageCase {
        PasskeyMessage reason;
        StringView expected;
    };
    MessageCase const cases[] = {
        { PasskeyMessage::SecurityKeyHasNoPasskey, "This security key has no passkey for this site. Try another way to sign in."sv },
        { PasskeyMessage::SecurityKeyAlreadyHasPasskey, "This security key already has a passkey for your account."sv },
        { PasskeyMessage::SecurityKeyPinBlocked, "Reconnect your security key and try again. After too many incorrect PINs you may need to reset the key."sv },
        { PasskeyMessage::SecurityKeyNotSupported, "Your security key doesn’t support this request."sv },
        { PasskeyMessage::PhoneHasNoPasskey, "Your phone has no passkey for this site. Try another way to sign in."sv },
        { PasskeyMessage::PhoneAlreadyHasPasskey, "This phone already has a passkey for your account."sv },
        { PasskeyMessage::PhoneNotSupported, "Your phone doesn’t support this request."sv },
    };

    for (auto const& c : cases) {
        h.passkeys.message(30, c.reason, str("msg.test"sv));
        VERIFY(h.passkeys.active(30));
        VERIFY(!h.passkeys.conditional(30));
        auto dialog = h.dialog_for(30);
        VERIFY(dialog.has_value());
        VERIFY(dialog->get_string("kind"sv) == "passkey-message"sv);
        VERIFY(dialog->get_string("title"sv) == "Passkeys for msg.test"sv);
        VERIFY(dialog->get_string("message"sv) == c.expected);

        auto token = *dialog->get_string("id"sv);
        u32 changes_before = h.changes;

        // Accepting a message does not dismiss or trigger callbacks.
        VERIFY(h.passkeys.answer(30, make_answer(token, true)));
        VERIFY(h.passkeys.active(30));
        VERIFY(h.changes == changes_before);

        // Hub dismiss (cancel = false) leaves messages visible.
        h.passkeys.dismiss(30);
        VERIFY(h.passkeys.active(30));
        VERIFY(h.changes == changes_before);

        // Explicit cancel = true dismisses the message cleanly.
        h.passkeys.dismiss(30, true);
        VERIFY(!h.passkeys.active(30));
        VERIFY(h.changes == changes_before + 1);
    }

    // Answering with accepted=false dismisses a message via cancel=true.
    h.passkeys.message(31, PasskeyMessage::PhoneNotSupported, str("msg.test"sv));
    auto token = h.token_for(31);
    VERIFY(h.passkeys.answer(31, make_answer(token, false)));
    VERIFY(!h.passkeys.active(31));
    VERIFY(h.choice_answers.is_empty());
    VERIFY(h.pin_answers.is_empty());
    VERIFY(h.touch_cancels.is_empty());
}

void test_pin_mismatch_and_nfc()
{
    Harness h;

    // Security key PIN requires at least 4 NFC code points.
    h.passkeys.pin(40, 401, PinPromptReason::SecurityKeyRequired, str("pin.test"sv));
    auto dialog = h.dialog_for(40);
    VERIFY(dialog.has_value());
    VERIFY(dialog->get_string("kind"sv) == "passkey-pin"sv);
    VERIFY(dialog->get_string("title"sv) == "Enter your security key PIN"sv);
    VERIFY(dialog->get_string("message"sv) == "Verify your identity for pin.test."sv);
    VERIFY(dialog->get_u64("pinMinimum"sv) == 4u);
    VERIFY(!dialog->has("warning"sv));
    auto token = *dialog->get_string("id"sv);

    // 3x NFD "e\u0301" = 6 code points in NFD, 3 code points in NFC -> too short for minimum 4.
    constexpr StringView nfd_three = "e\xCC\x81" "e\xCC\x81" "e\xCC\x81"sv;
    u32 changes_before = h.changes;
    VERIFY(h.passkeys.answer(40, make_answer(token, true, nfd_three)));
    VERIFY(h.passkeys.active(40));
    VERIFY(h.pin_answers.is_empty());
    VERIFY(h.changes == changes_before + 1);
    VERIFY(h.dialog_for(40)->get_string("warning"sv) == "The PIN is too short."sv);

    // 4x NFD "e\u0301" = 4 code points in NFC -> accepted.
    constexpr StringView nfd_four = "e\xCC\x81" "e\xCC\x81" "e\xCC\x81" "e\xCC\x81"sv;
    VERIFY(h.passkeys.answer(40, make_answer(token, true, nfd_four)));
    VERIFY(!h.passkeys.active(40));
    VERIFY(h.pin_answers.size() == 1);
    VERIFY(h.pin_answers[0].view == 40 && h.pin_answers[0].answer == 401);
    VERIFY(h.pin_answers[0].pin.has_value() && h.pin_answers[0].pin->bytes_as_string_view() == nfd_four);

    // Wrong PIN reasons include initial warning.
    h.passkeys.pin(41, 402, PinPromptReason::SecurityKeyWrong, str("pin.test"sv));
    VERIFY(h.dialog_for(41)->get_u64("pinMinimum"sv) == 4u);
    VERIFY(h.dialog_for(41)->get_string("warning"sv) == "Incorrect PIN. Try again."sv);

    h.passkeys.pin(41, 403, PinPromptReason::BrowserPinWrong, str("pin.test"sv));
    VERIFY(h.dialog_for(41)->get_u64("pinMinimum"sv) == WebView::shortest_browser_pin);
    VERIFY(h.dialog_for(41)->get_string("warning"sv) == "Incorrect PIN. Try again."sv);

    // Browser PIN requires at least 6 NFC code points.
    h.passkeys.pin(42, 404, PinPromptReason::BrowserPinRequired, str("pin.test"sv));
    auto browser_token = h.token_for(42);
    VERIFY(h.dialog_for(42)->get_string("title"sv) == "Enter your passkey PIN"sv);

    constexpr StringView nfd_five = "e\xCC\x81" "e\xCC\x81" "e\xCC\x81" "e\xCC\x81" "e\xCC\x81"sv;
    constexpr StringView nfd_six = "e\xCC\x81" "e\xCC\x81" "e\xCC\x81" "e\xCC\x81" "e\xCC\x81" "e\xCC\x81"sv;
    VERIFY(h.passkeys.answer(42, make_answer(browser_token, true, nfd_five)));
    VERIFY(h.passkeys.active(42));
    VERIFY(h.dialog_for(42)->get_string("warning"sv) == "The PIN is too short."sv);
    VERIFY(h.passkeys.answer(42, make_answer(browser_token, true, nfd_six)));
    VERIFY(!h.passkeys.active(42));
    VERIFY(h.pin_answers.size() == 2 && h.pin_answers[1].answer == 404);

    // NewBrowserPin checks minimum length first, then exact confirmation match.
    h.passkeys.pin(43, 405, PinPromptReason::NewBrowserPin, str("pin.test"sv));
    auto new_dialog = h.dialog_for(43);
    VERIFY(new_dialog.has_value());
    VERIFY(new_dialog->get_string("kind"sv) == "passkey-new-pin"sv);
    VERIFY(new_dialog->get_string("title"sv) == "Choose a passkey PIN"sv);
    VERIFY(new_dialog->get_u64("pinMinimum"sv) == WebView::shortest_browser_pin);
    auto new_token = *new_dialog->get_string("id"sv);

    // Too short takes precedence over mismatch.
    VERIFY(h.passkeys.answer(43, make_answer(new_token, true, "123"sv, "456"sv)));
    VERIFY(h.passkeys.active(43));
    VERIFY(h.dialog_for(43)->get_string("warning"sv) == "The PIN is too short."sv);

    // Missing confirm fails with mismatch.
    VERIFY(h.passkeys.answer(43, make_answer(new_token, true, "123456"sv)));
    VERIFY(h.passkeys.active(43));
    VERIFY(h.dialog_for(43)->get_string("warning"sv) == "The PINs don’t match."sv);

    // Different confirm fails with mismatch.
    VERIFY(h.passkeys.answer(43, make_answer(new_token, true, "123456"sv, "123457"sv)));
    VERIFY(h.passkeys.active(43));
    VERIFY(h.dialog_for(43)->get_string("warning"sv) == "The PINs don’t match."sv);

    // Canonically equivalent but distinct confirm string fails exact confirmation check.
    VERIFY(h.passkeys.answer(43, make_answer(new_token, true, "e\xCC\x81" "23456"sv, "\xC3\xA9" "23456"sv)));
    VERIFY(h.passkeys.active(43));
    VERIFY(h.dialog_for(43)->get_string("warning"sv) == "The PINs don’t match."sv);

    // Matching confirm succeeds.
    VERIFY(h.passkeys.answer(43, make_answer(new_token, true, "123456"sv, "123456"sv)));
    VERIFY(!h.passkeys.active(43));
    VERIFY(h.pin_answers.size() == 3);
    VERIFY(h.pin_answers[2].view == 43 && h.pin_answers[2].answer == 405);
    VERIFY(h.pin_answers[2].pin == "123456"sv);
}

void test_cancel_and_dismiss()
{
    Harness h;

    // Dismissing an inactive view is a no-op.
    h.passkeys.dismiss(999);
    h.passkeys.dismiss(999, true);
    VERIFY(h.changes == 0);

    // Hub dismiss (cancel = false) on Touch clears prompt and QR without calling cancel_touch.
    h.passkeys.touch(50, 501, SecurityKeyPromptKind::SignIn, str("touch.test"sv), make_synthetic_qr(21));
    VERIFY(h.dialog_for(50).has_value());
    VERIFY(h.uploads.size() == 1);
    u32 changes_before = h.changes;
    h.passkeys.dismiss(50);
    VERIFY(!h.passkeys.active(50));
    VERIFY(h.changes == changes_before + 1);
    VERIFY(h.touch_cancels.is_empty());
    VERIFY(h.removed_images.size() == 1 && h.removed_images[0] == expected_qr_key);

    // Explicit cancel = true on Touch calls cancel_touch and clears QR.
    h.passkeys.touch(50, 502, SecurityKeyPromptKind::SignIn, str("touch.test"sv), make_synthetic_qr(21));
    VERIFY(h.dialog_for(50).has_value());
    VERIFY(h.uploads.size() == 2);
    h.passkeys.dismiss(50, true);
    VERIFY(!h.passkeys.active(50));
    VERIFY(h.touch_cancels.size() == 1);
    VERIFY(h.touch_cancels[0].view == 50 && h.touch_cancels[0].answer == 502);
    VERIFY(h.removed_images.size() == 2);

    // Answering Touch with accepted=true is a no-op; accepted=false cancels.
    h.passkeys.touch(50, 503, SecurityKeyPromptKind::SignIn, str("touch.test"sv), {});
    auto touch_token = h.token_for(50);
    VERIFY(h.passkeys.answer(50, make_answer(touch_token, true)));
    VERIFY(h.passkeys.active(50));
    VERIFY(h.touch_cancels.size() == 1);
    VERIFY(h.passkeys.answer(50, make_answer(touch_token, false)));
    VERIFY(!h.passkeys.active(50));
    VERIFY(h.touch_cancels.size() == 2 && h.touch_cancels[1].answer == 503);

    // Hub dismiss on Choice and Pin cancels them.
    Vector<Utf16String> options { u16("dave@example.test"sv) };
    h.passkeys.choice(51, 504, PasskeyChoiceKind::Account, str("cancel.test"sv), options);
    h.passkeys.dismiss(51);
    VERIFY(!h.passkeys.active(51));
    VERIFY(h.choice_answers.size() == 1);
    VERIFY(h.choice_answers[0].view == 51 && h.choice_answers[0].answer == 504 && !h.choice_answers[0].choice.has_value());

    h.passkeys.pin(52, 505, PinPromptReason::BrowserPinRequired, str("cancel.test"sv));
    h.passkeys.dismiss(52);
    VERIFY(!h.passkeys.active(52));
    VERIFY(h.pin_answers.size() == 1);
    VERIFY(h.pin_answers[0].view == 52 && h.pin_answers[0].answer == 505 && !h.pin_answers[0].pin.has_value());

    // Direct answer(accepted=false) on Pin cancels it.
    h.passkeys.pin(52, 506, PinPromptReason::SecurityKeyRequired, str("cancel.test"sv));
    auto pin_token = h.token_for(52);
    VERIFY(h.passkeys.answer(52, make_answer(pin_token, false)));
    VERIFY(!h.passkeys.active(52));
    VERIFY(h.pin_answers.size() == 2 && h.pin_answers[1].answer == 506 && !h.pin_answers[1].pin.has_value());

    // erase() does not invoke on_change; cancel=true still notifies the callback.
    h.passkeys.pin(53, 507, PinPromptReason::BrowserPinRequired, str("erase.test"sv));
    changes_before = h.changes;
    h.passkeys.erase(53, false);
    VERIFY(!h.passkeys.active(53));
    VERIFY(h.changes == changes_before);
    VERIFY(h.pin_answers.size() == 2);

    h.passkeys.pin(53, 508, PinPromptReason::BrowserPinRequired, str("erase.test"sv));
    changes_before = h.changes;
    h.passkeys.erase(53, true);
    VERIFY(!h.passkeys.active(53));
    VERIFY(h.changes == changes_before);
    VERIFY(h.pin_answers.size() == 3 && h.pin_answers[2].answer == 508 && !h.pin_answers[2].pin.has_value());
}

void test_qr_matrix_quiet_zone()
{
    Harness h;

    // Version 1 (21x21) QR matrix with dark borders to verify exact 4-module quiet zone.
    auto qr21 = make_synthetic_qr(21);
    h.passkeys.touch(60, 601, SecurityKeyPromptKind::CreatePasskey, str("qr.test"sv), MUST(ByteBuffer::copy(qr21)));
    auto dialog21 = h.dialog_for(60);
    VERIFY(dialog21.has_value());
    VERIFY(dialog21->get_string("kind"sv) == "passkey-touch"sv);
    VERIFY(dialog21->get_string("title"sv) == "Create a passkey for qr.test"sv);
    VERIFY(dialog21->get_string("message"sv) == expected_phone_instruction);
    VERIFY(dialog21->get_u64("qrImage"sv) == expected_qr_key);
    VERIFY(dialog21->get_u64("qrSize"sv) == 203u);
    VERIFY(h.uploads.size() == 1);
    verify_qr_pixels(h.uploads[0], qr21, 21);

    // Subsequent append_local on the same view reuses the uploaded image.
    auto dialog21_again = h.dialog_for(60);
    VERIFY(dialog21_again.has_value());
    VERIFY(dialog21_again->get_u64("qrImage"sv) == expected_qr_key);
    VERIFY(h.uploads.size() == 1);

    // Version 2 (25x25) QR matrix.
    auto qr25 = make_synthetic_qr(25);
    h.passkeys.touch(61, 602, SecurityKeyPromptKind::SignIn, str("qr.test"sv), MUST(ByteBuffer::copy(qr25)));
    auto dialog25 = h.dialog_for(61);
    VERIFY(dialog25.has_value());
    VERIFY(dialog25->get_u64("qrSize"sv) == 198u);
    VERIFY(h.uploads.size() == 2);
    verify_qr_pixels(h.uploads[1], qr25, 25);

    // Failed upload falls back to security key instructions without qrImage.
    h.allow_upload = false;
    h.passkeys.touch(62, 603, SecurityKeyPromptKind::SignIn, str("qr.test"sv), make_synthetic_qr(21));
    auto fallback = h.dialog_for(62);
    VERIFY(fallback.has_value());
    VERIFY(!fallback->has("qrImage"sv));
    VERIFY(!fallback->has("qrSize"sv));
    VERIFY(fallback->get_string("message"sv) == expected_key_instruction);
    VERIFY(h.uploads.size() == 2);
    h.allow_upload = true;

    // Invalid QR sizes are rejected cleanly without uploading.
    for (size_t bad_size : { 0zu, 20zu * 20zu, 22zu * 22zu, 181zu * 181zu }) {
        auto bad = MUST(ByteBuffer::create_zeroed(bad_size));
        h.passkeys.touch(63, 604, SecurityKeyPromptKind::SignIn, str("qr.test"sv), move(bad));
        auto d = h.dialog_for(63);
        VERIFY(d.has_value());
        VERIFY(!d->has("qrImage"sv));
        VERIFY(d->get_string("message"sv) == expected_key_instruction);
        VERIFY(h.uploads.size() == 2);
    }
}

void test_switching_views()
{
    Harness h;
    h.passkeys.touch(70, 701, SecurityKeyPromptKind::SignIn, str("one.test"sv), make_synthetic_qr(21));
    h.passkeys.touch(71, 702, SecurityKeyPromptKind::SignIn, str("two.test"sv), make_synthetic_qr(25));
    h.passkeys.pin(72, 703, PinPromptReason::BrowserPinRequired, str("three.test"sv));

    // View 70 uploads its 21x21 QR (width 203).
    auto d70 = h.dialog_for(70);
    VERIFY(d70.has_value() && d70->get_u64("qrSize"sv) == 203u);
    VERIFY(h.uploads.size() == 1 && h.removed_images.is_empty());

    // Switching to view 71 removes view 70's image and uploads view 71's 25x25 QR (width 198).
    auto d71 = h.dialog_for(71);
    VERIFY(d71.has_value() && d71->get_u64("qrSize"sv) == 198u);
    VERIFY(h.removed_images.size() == 1 && h.uploads.size() == 2);

    // Switching to view 72 (PIN prompt) removes the QR image without uploading.
    auto d72 = h.dialog_for(72);
    VERIFY(d72.has_value() && d72->get_string("kind"sv) == "passkey-pin"sv);
    VERIFY(h.removed_images.size() == 2 && h.uploads.size() == 2);

    // Switching back to view 70 re-uploads its QR image.
    VERIFY(h.dialog_for(70).has_value());
    VERIFY(h.uploads.size() == 3);

    // Switching to view 73 (no prompt) clears the QR image and leaves state untouched.
    VERIFY(!h.dialog_for(73).has_value());
    VERIFY(h.removed_images.size() == 3);

    // Existing dialog on state suppresses passkey dialog and clears any active QR image.
    VERIFY(h.dialog_for(70).has_value());
    VERIFY(h.uploads.size() == 4);
    JsonObject state_with_dialog;
    JsonObject existing;
    existing.set("kind"sv, "alert"sv);
    state_with_dialog.set("dialog"sv, move(existing));
    h.passkeys.append_local(state_with_dialog, 70);
    VERIFY(state_with_dialog.get_object("dialog"sv)->get_string("kind"sv) == "alert"sv);
    VERIFY(h.removed_images.size() == 4);

    // Replacing a QR touch prompt on the same view clears the image without cancelling touch.
    VERIFY(h.dialog_for(70).has_value());
    VERIFY(h.uploads.size() == 5);
    h.passkeys.pin(70, 704, PinPromptReason::SecurityKeyRequired, str("one.test"sv));
    VERIFY(h.removed_images.size() == 5);
    VERIFY(h.touch_cancels.is_empty());
    VERIFY(h.dialog_for(70)->get_string("kind"sv) == "passkey-pin"sv);
}

void test_phone_status()
{
    Harness h;
    h.passkeys.touch(80, 801, SecurityKeyPromptKind::SignIn, str("phone.test"sv), make_synthetic_qr(21));
    auto initial = h.dialog_for(80);
    VERIFY(initial.has_value() && initial->get_u64("qrImage"sv) == expected_qr_key);
    VERIFY(h.uploads.size() == 1 && h.removed_images.is_empty());

    struct StatusCase {
        PhonePromptState state;
        StringView message;
    };
    StatusCase const non_qr_cases[] = {
        { PhonePromptState::BluetoothIsOff, "Turn on Bluetooth to use your phone, or touch your security key."sv },
        { PhonePromptState::BluetoothIsNotAllowed, "Allow DerpBird to use Bluetooth in system settings, or touch your security key."sv },
        { PhonePromptState::NoBluetooth, "This computer has no Bluetooth. Connect and touch your security key."sv },
        { PhonePromptState::Connecting, "Connecting to your phone…"sv },
        { PhonePromptState::WaitingForUser, "Continue on your phone."sv },
    };

    for (size_t i = 0; i < sizeof(non_qr_cases) / sizeof(non_qr_cases[0]); ++i) {
        u32 changes_before = h.changes;
        h.passkeys.phone(80, non_qr_cases[i].state);
        VERIFY(h.changes == changes_before + 1);
        auto d = h.dialog_for(80);
        VERIFY(d.has_value());
        VERIFY(d->get_string("message"sv) == non_qr_cases[i].message);
        VERIFY(!d->has("qrImage"sv));
        VERIFY(!d->has("qrSize"sv));
        VERIFY(h.removed_images.size() == 1);
        VERIFY(h.uploads.size() == 1);
    }

    // Returning to ShowsQRCode restores instruction and re-uploads QR on next append_local.
    u32 changes_before = h.changes;
    h.passkeys.phone(80, PhonePromptState::ShowsQRCode);
    VERIFY(h.changes == changes_before + 1);
    auto restored = h.dialog_for(80);
    VERIFY(restored.has_value());
    VERIFY(restored->get_string("message"sv) == expected_phone_instruction);
    VERIFY(restored->get_u64("qrImage"sv) == expected_qr_key);
    VERIFY(restored->get_u64("qrSize"sv) == 203u);
    VERIFY(h.uploads.size() == 2);

    // Phone status updates are ignored when the touch prompt has no QR or the view is inactive.
    h.passkeys.touch(81, 802, SecurityKeyPromptKind::SignIn, str("keyonly.test"sv), {});
    changes_before = h.changes;
    h.passkeys.phone(81, PhonePromptState::Connecting);
    h.passkeys.phone(82, PhonePromptState::Connecting);
    VERIFY(h.changes == changes_before);
    VERIFY(h.dialog_for(81)->get_string("message"sv) == expected_key_instruction);
}

}

int main()
{
    test_choice_and_wrong_ids();
    test_conditional_typing();
    test_messages();
    test_pin_mismatch_and_nfc();
    test_cancel_and_dismiss();
    test_qr_matrix_quiet_zone();
    test_switching_views();
    test_phone_status();
    return 0;
}
