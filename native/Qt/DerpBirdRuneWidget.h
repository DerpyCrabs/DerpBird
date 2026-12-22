#pragma once

#include <AK/Function.h>
#include <AK/JsonObject.h>
#include <AK/JsonValue.h>
#include <AK/String.h>
#include <AK/StringView.h>
#include <UI/Qt/WheelInput.h>
#include <QApplication>
#include <QClipboard>
#include <QCursor>
#include <QEvent>
#include <QFocusEvent>
#include <QGuiApplication>
#include <QImage>
#include <QInputMethodEvent>
#include <QKeyEvent>
#include <QMouseEvent>
#include <QPainter>
#include <QPointer>
#include <QRect>
#include <QRegion>
#include <UI/Qt/SurfacePixelCoverage.h>
#include <QResizeEvent>
#include <QTimer>
#include <QWheelEvent>
#include <QWidget>
#include <QWindow>
#include <cmath>
#include <cstring>

extern "C" {
#include <UI/Qt/derpbird_ui.h>
}

namespace Ladybird {

class DerpBirdRuneWidget;

inline u64 derpbird_fnv1a_64(StringView s)
{
    u64 h = 14695981039346656037ULL;
    for (size_t i = 0; i < s.length(); ++i)
        h = (h ^ static_cast<u8>(s[i])) * 1099511628211ULL;
    return h == 0ULL ? 1ULL : h;
}

inline u32 qt_mods_to_rune(Qt::KeyboardModifiers mods)
{
    u32 bits = 0;
    if (mods & Qt::ShiftModifier) bits |= 1u;
    if (mods & Qt::ControlModifier) bits |= 2u;
    if (mods & Qt::AltModifier) bits |= 4u;
    if (mods & Qt::MetaModifier) bits |= 8u;
    return bits;
}

inline u32 qt_button_to_rune(Qt::MouseButton btn)
{
    switch (btn) {
    case Qt::LeftButton: return 0u;
    case Qt::MiddleButton: return 1u;
    case Qt::RightButton: return 2u;
    case Qt::BackButton: return 8u;
    case Qt::ForwardButton: return 9u;
    default: return 3u;
    }
}

inline u32 qt_key_to_xkb_keysym(QKeyEvent const* ev)
{
    switch (ev->key()) {
    case Qt::Key_Backspace: return 0xff08u;
    case Qt::Key_Tab: return 0xff09u;
    case Qt::Key_Backtab: return 0xfe20u;
    case Qt::Key_Return: return 0xff0du;
    case Qt::Key_Enter: return 0xff8du;
    case Qt::Key_Escape: return 0xff1bu;
    case Qt::Key_Delete: return 0xffffu;
    case Qt::Key_Home: return 0xff50u;
    case Qt::Key_Left: return 0xff51u;
    case Qt::Key_Up: return 0xff52u;
    case Qt::Key_Right: return 0xff53u;
    case Qt::Key_Down: return 0xff54u;
    case Qt::Key_PageUp: return 0xff55u;
    case Qt::Key_PageDown: return 0xff56u;
    case Qt::Key_End: return 0xff57u;
    case Qt::Key_F1: return 0xffbeu;
    case Qt::Key_F2: return 0xffbfu;
    case Qt::Key_F3: return 0xffc0u;
    case Qt::Key_F4: return 0xffc1u;
    case Qt::Key_F5: return 0xffc2u;
    case Qt::Key_F6: return 0xffc3u;
    case Qt::Key_F7: return 0xffc4u;
    case Qt::Key_F8: return 0xffc5u;
    case Qt::Key_F9: return 0xffc6u;
    case Qt::Key_F10: return 0xffc7u;
    case Qt::Key_F11: return 0xffc8u;
    case Qt::Key_F12: return 0xffc9u;
    case Qt::Key_Menu: return 0xff67u;
    default: break;
    }
    if (u32 native = ev->nativeVirtualKey(); native != 0)
        return native;
    int k = ev->key();
    if (k >= 0x20 && k <= 0x7e) {
        if (!(ev->modifiers() & Qt::ShiftModifier) && k >= 'A' && k <= 'Z')
            return static_cast<u32>(k + 32);
        return static_cast<u32>(k);
    }
    return 0u;
}

inline Qt::CursorShape rune_cursor_to_qt(u32 shape)
{
    switch (shape) {
    case 1u: return Qt::PointingHandCursor;
    case 2u: return Qt::IBeamCursor;
    case 3u: return Qt::OpenHandCursor;
    case 4u: return Qt::SizeVerCursor;
    case 5u: return Qt::SizeHorCursor;
    case 6u: return Qt::PointingHandCursor;
    case 7u: return Qt::ClosedHandCursor;
    default: return Qt::ArrowCursor;
    }
}

class DerpBirdRuneWidget : public QWidget {
public:
    static constexpr u32 KIND_CHROME = 0u;
    static constexpr u32 KIND_APP_DOWNLOADS = 1u;
    static constexpr u32 KIND_DEVTOOLS = 2u;

    DerpBirdRuneWidget(u32 kind, QWidget* parent = nullptr)
        : QWidget(parent)
        , m_kind(kind)
    {
        setMouseTracking(true);
        setFocusPolicy(Qt::StrongFocus);
        setContextMenuPolicy(Qt::PreventContextMenu);
        setAttribute(Qt::WA_OpaquePaintEvent, false);
        setAttribute(Qt::WA_NoSystemBackground, true);
        setAttribute(Qt::WA_InputMethodEnabled, true);

        m_tick_timer.setSingleShot(true);
        connect(&m_tick_timer, &QTimer::timeout, this, [this] {
            if (!m_host)
                return;
            derpbird_ui_tick(m_host);
            flush();
        });

        m_flush_timer.setSingleShot(true);
        connect(&m_flush_timer, &QTimer::timeout, this, [this] {
            if (m_flush_queued)
                flush();
        });

        ensure_host();
    }

    ~DerpBirdRuneWidget() override
    {
        m_tick_timer.stop();
        m_flush_timer.stop();
        if (m_host) {
            derpbird_ui_destroy(m_host);
            m_host = nullptr;
        }
    }

    Function<void(JsonObject const&)> on_command;
    Function<void(UiFrameInfo const&)> on_frame_info;
    Function<void(QString const&)> on_drag_start;
    Function<void(QRegion const&)> on_pixels_updated;
    QPointer<QWidget> overlay_partner;

    void push_json(u32 kind, StringView json, int coalesce_ms = 0)
    {
        ensure_host();
        if (!m_host)
            return;
        derpbird_ui_push_json(m_host, kind, reinterpret_cast<uint8_t const*>(json.characters_without_null_termination()), json.length());
        schedule_flush(coalesce_ms);
    }

    void push_json(u32 kind, String const& json, int coalesce_ms = 0)
    {
        push_json(kind, json.bytes_as_string_view(), coalesce_ms);
    }

    void push_json_now(u32 kind, StringView json)
    {
        ensure_host();
        if (!m_host)
            return;
        derpbird_ui_push_json(m_host, kind, reinterpret_cast<uint8_t const*>(json.characters_without_null_termination()), json.length());
        flush();
    }

    void set_image(u64 key, QImage const& img)
    {
        ensure_host();
        if (!m_host || img.isNull())
            return;
        QImage rgba = img.format() == QImage::Format_RGBA8888 ? img : img.convertToFormat(QImage::Format_RGBA8888);
        if (rgba.width() <= 0 || rgba.height() <= 0)
            return;
        if (rgba.bytesPerLine() == rgba.width() * 4) {
            derpbird_ui_set_image(m_host, key, static_cast<u32>(rgba.width()), static_cast<u32>(rgba.height()),
                rgba.constBits(), static_cast<size_t>(rgba.sizeInBytes()));
        } else {
            QByteArray packed(rgba.width() * rgba.height() * 4, Qt::Uninitialized);
            for (int y = 0; y < rgba.height(); ++y)
                std::memcpy(packed.data() + y * rgba.width() * 4, rgba.constScanLine(y), static_cast<size_t>(rgba.width() * 4));
            derpbird_ui_set_image(m_host, key, static_cast<u32>(rgba.width()), static_cast<u32>(rgba.height()),
                reinterpret_cast<uint8_t const*>(packed.constData()), static_cast<size_t>(packed.size()));
        }
        schedule_flush();
    }

    UiFrameInfo const& frame_info() const { return m_info; }

    void sync_size_for_paint()
    {
        ensure_host();
        if (!m_host || m_in_flush)
            return;
        float sc = current_dpr();
        float w = static_cast<float>(qMax(1, width()));
        float h = static_cast<float>(qMax(1, height()));
        if (std::abs(w - m_last_w) > 0.25f || std::abs(h - m_last_h) > 0.25f || std::abs(sc - m_scale) > 0.005f) {
            m_last_w = w;
            m_last_h = h;
            m_scale = sc;
            derpbird_ui_resize(m_host, w, h, sc);
            flush(false);
        }
    }

    QImage current_image() const
    {
        if (!m_host)
            return {};
        uint32_t pw = 0, ph = 0;
        uint32_t const* px = derpbird_ui_pixels(m_host, &pw, &ph);
        if (!px || pw == 0 || ph == 0)
            return {};
        QImage img(reinterpret_cast<uchar const*>(px), static_cast<int>(pw), static_cast<int>(ph),
            static_cast<int>(pw * 4), QImage::Format_ARGB32_Premultiplied);
        img.setDevicePixelRatio(m_scale);
        return img;
    }

    void forward_mouse_move(QPointF pos, Qt::KeyboardModifiers mods)
    {
        ensure_host();
        if (!m_host)
            return;
        m_has_pending_move = true;
        m_pending_move_pos = pos;
        m_pending_move_mods = mods;
        schedule_flush(0);
    }

    void forward_mouse_button(QPointF pos, Qt::MouseButton btn, bool down, Qt::KeyboardModifiers mods)
    {
        ensure_host();
        if (!m_host)
            return;
        drain_pending_move();
        derpbird_ui_pointer_button(m_host, static_cast<float>(pos.x()), static_cast<float>(pos.y()),
            qt_button_to_rune(btn), down ? 1u : 0u, qt_mods_to_rune(mods));
        flush();
    }

    void forward_wheel(QPointF pos, QWheelEvent const& ev)
    {
        ensure_host();
        if (!m_host)
            return;
        drain_pending_move();
        auto delta = wheel_delta_from_qt_event(ev);
        derpbird_ui_pointer_wheel(m_host, static_cast<float>(pos.x()), static_cast<float>(pos.y()),
            static_cast<float>(delta.delta.x()), static_cast<float>(delta.delta.y()), qt_mods_to_rune(ev.modifiers()));
        flush();
    }

    void forward_leave()
    {
        if (!m_host)
            return;
        m_has_pending_move = false;
        derpbird_ui_pointer_leave(m_host);
        flush();
    }

    void forward_key(QKeyEvent* ev, bool down)
    {
        ensure_host();
        if (!m_host)
            return;
        drain_pending_move();
        u32 sym = qt_key_to_xkb_keysym(ev);
        u32 mods = qt_mods_to_rune(ev->modifiers());
        QString txt = down ? ev->text() : QString {};
        bool printable = !txt.isEmpty() && txt[0].unicode() >= 0x20u && txt[0].unicode() != 0x7fu;
        QByteArray utf8 = printable ? txt.toUtf8() : QByteArray {};
        derpbird_ui_key(m_host, ev->nativeScanCode(), sym, down ? 1u : 0u, ev->isAutoRepeat() ? 1u : 0u, mods,
            utf8.isEmpty() ? nullptr : reinterpret_cast<uint8_t const*>(utf8.constData()), static_cast<size_t>(utf8.size()));
        flush();
    }

    void flush(bool schedule_repaint = true)
    {
        if (!m_host || m_in_flush)
            return;
        m_flush_queued = false;
        m_flush_timer.stop();
        m_in_flush = true;
        drain_pending_move();
        QRegion damage;
        auto update_host = [&] {
            bool changed = derpbird_ui_update(m_host);
            derpbird_ui_info(m_host, &m_info);
            if (!changed || !schedule_repaint)
                return;
            if (!m_info.damage_count) {
                damage = rect();
                return;
            }
            for (u32 i = 0; i < m_info.damage_count; ++i) {
                auto const* tile = &m_info.damage_rects.data[4 * i];
                damage += widget_damage_rect(tile[0], tile[1], tile[2], tile[3], m_scale);
            }
        };
        update_host();

        if (m_info.has_clipboard) {
            size_t len = 0;
            uint8_t const* ptr = derpbird_ui_clipboard_ptr(m_host, &len);
            if (ptr && len > 0) {
                if (auto* cb = QGuiApplication::clipboard())
                    cb->setText(QString::fromUtf8(reinterpret_cast<char const*>(ptr), static_cast<qsizetype>(len)));
            }
        }

        if (m_info.paste_target != 0) {
            if (auto* cb = QGuiApplication::clipboard()) {
                QByteArray utf8 = cb->text().toUtf8();
                if (!utf8.isEmpty()) {
                    derpbird_ui_paste(m_host, m_info.paste_target,
                        reinterpret_cast<uint8_t const*>(utf8.constData()), static_cast<size_t>(utf8.size()));
                    update_host();
                }
            }
        }

        if (m_info.cursor != m_last_cursor) {
            m_last_cursor = m_info.cursor;
            setCursor(rune_cursor_to_qt(m_info.cursor));
        }

        if (m_info.next_timer_ms >= 0) {
            int delay = m_info.next_timer_ms == 0 ? 8 : m_info.next_timer_ms;
            if (!m_tick_timer.isActive() || m_tick_timer.remainingTime() > delay)
                m_tick_timer.start(delay);
        } else {
            m_tick_timer.stop();
        }

        QByteArray pending_commands;
        if (m_info.has_commands) {
            size_t len = 0;
            uint8_t const* ptr = derpbird_ui_commands_ptr(m_host, &len);
            if (ptr && len > 0)
                pending_commands = QByteArray(reinterpret_cast<char const*>(ptr), static_cast<qsizetype>(len));
            derpbird_ui_commands_clear(m_host);
        }

        QString pending_drag;
        if (m_info.has_drag) {
            size_t len = 0;
            uint8_t const* ptr = derpbird_ui_drag_ptr(m_host, &len);
            if (ptr && len > 0)
                pending_drag = QString::fromUtf8(reinterpret_cast<char const*>(ptr), static_cast<qsizetype>(len));
        }

        if (!damage.isEmpty()) {
            update(damage);
            if (on_pixels_updated)
                on_pixels_updated(damage);
        }

        m_in_flush = false;

        if (on_frame_info)
            on_frame_info(m_info);

        if (!pending_commands.isEmpty() && on_command) {
            for (QByteArray const& line : pending_commands.split('\n')) {
                QByteArray trimmed = line.trimmed();
                if (trimmed.isEmpty())
                    continue;
                auto parsed = JsonValue::from_string(StringView { trimmed.constData(), static_cast<size_t>(trimmed.size()) });
                if (!parsed.is_error() && parsed.value().is_object())
                    on_command(parsed.value().as_object());
            }
        }

        if (!pending_drag.isEmpty() && on_drag_start)
            on_drag_start(pending_drag);

        if (m_flush_queued && !m_flush_timer.isActive())
            m_flush_timer.start(0);
    }

    void schedule_flush(int delay_ms = 0)
    {
        m_flush_queued = true;
        if (!m_flush_timer.isActive() || (delay_ms == 0 && m_flush_timer.remainingTime() > 0))
            m_flush_timer.start(delay_ms);
    }

protected:
    bool event(QEvent* ev) override
    {
        if (ev->type() == QEvent::DevicePixelRatioChange || ev->type() == QEvent::ScreenChangeInternal)
            sync_size();
        return QWidget::event(ev);
    }

    void paintEvent(QPaintEvent* ev) override
    {
        sync_size_for_paint();
        QImage img = current_image();
        if (img.isNull())
            return;
        QPainter painter(this);
        painter.setRenderHint(QPainter::SmoothPixmapTransform, false);
        painter.setCompositionMode(QPainter::CompositionMode_Source);
        painter.setClipRegion(ev->region(), Qt::IntersectClip);
        painter.drawImage(QPointF(0.0, 0.0), img);
    }

    void resizeEvent(QResizeEvent* ev) override
    {
        QWidget::resizeEvent(ev);
        sync_size();
    }

    void showEvent(QShowEvent* ev) override
    {
        QWidget::showEvent(ev);
        sync_size();
    }

    void mouseMoveEvent(QMouseEvent* ev) override
    {
        forward_mouse_move(ev->position(), ev->modifiers());
        ev->accept();
    }

    void mousePressEvent(QMouseEvent* ev) override
    {
        setFocus(Qt::MouseFocusReason);
        forward_mouse_button(ev->position(), ev->button(), true, ev->modifiers());
        ev->accept();
    }

    void mouseReleaseEvent(QMouseEvent* ev) override
    {
        forward_mouse_button(ev->position(), ev->button(), false, ev->modifiers());
        ev->accept();
    }

    void leaveEvent(QEvent* ev) override
    {
        if (!overlay_partner || !overlay_partner->isVisible() || !overlay_partner->underMouse())
            forward_leave();
        QWidget::leaveEvent(ev);
    }

    void wheelEvent(QWheelEvent* ev) override
    {
        forward_wheel(ev->position(), *ev);
        ev->accept();
    }

    void keyPressEvent(QKeyEvent* ev) override
    {
        forward_key(ev, true);
        ev->accept();
    }

    void keyReleaseEvent(QKeyEvent* ev) override
    {
        forward_key(ev, false);
        ev->accept();
    }

    void focusInEvent(QFocusEvent* ev) override
    {
        QWidget::focusInEvent(ev);
        if (m_host) {
            derpbird_ui_focus_changed(m_host, 1u);
            flush();
        }
    }

    void focusOutEvent(QFocusEvent* ev) override
    {
        QWidget::focusOutEvent(ev);
        if (m_host) {
            derpbird_ui_focus_changed(m_host, 0u);
            flush();
        }
    }

    void inputMethodEvent(QInputMethodEvent* ev) override
    {
        if (!m_host)
            return;
        QByteArray pre = ev->preeditString().toUtf8();
        derpbird_ui_ime_preedit(m_host,
            pre.isEmpty() ? nullptr : reinterpret_cast<uint8_t const*>(pre.constData()),
            static_cast<size_t>(pre.size()),
            pre.isEmpty() ? -1 : static_cast<int32_t>(pre.size()),
            pre.isEmpty() ? -1 : static_cast<int32_t>(pre.size()));
        if (!ev->commitString().isEmpty()) {
            QByteArray commit = ev->commitString().toUtf8();
            derpbird_ui_ime_commit(m_host,
                reinterpret_cast<uint8_t const*>(commit.constData()),
                static_cast<size_t>(commit.size()));
        }
        flush();
        ev->accept();
    }

    QVariant inputMethodQuery(Qt::InputMethodQuery query) const override
    {
        if (query == Qt::ImEnabled)
            return m_info.ime_enabled != 0;
        if (query == Qt::ImCursorRectangle)
            return QRect(qRound(m_info.ime_x), qRound(m_info.ime_y), qMax(1, qRound(m_info.ime_w)), qMax(16, qRound(m_info.ime_h)));
        return QWidget::inputMethodQuery(query);
    }

private:
    float current_dpr() const
    {
        qreal dpr = devicePixelRatioF();
        if (window() && window()->windowHandle())
            dpr = qMax(dpr, window()->windowHandle()->devicePixelRatio());
        return static_cast<float>(qMax(1.0, dpr));
    }

    void drain_pending_move()
    {
        if (!m_has_pending_move || !m_host)
            return;
        m_has_pending_move = false;
        derpbird_ui_pointer_move(m_host, static_cast<float>(m_pending_move_pos.x()),
            static_cast<float>(m_pending_move_pos.y()), qt_mods_to_rune(m_pending_move_mods));
    }

    void ensure_host()
    {
        if (m_host)
            return;
        m_scale = current_dpr();
        float w = static_cast<float>(qMax(1, width()));
        float h = static_cast<float>(qMax(1, height()));
        m_host = derpbird_ui_create(m_kind, w, h, m_scale);
        m_last_w = w;
        m_last_h = h;
    }

    void sync_size()
    {
        ensure_host();
        if (!m_host)
            return;
        float sc = current_dpr();
        float w = static_cast<float>(qMax(1, width()));
        float h = static_cast<float>(qMax(1, height()));
        if (std::abs(w - m_last_w) > 0.25f || std::abs(h - m_last_h) > 0.25f || std::abs(sc - m_scale) > 0.005f) {
            m_last_w = w;
            m_last_h = h;
            m_scale = sc;
            derpbird_ui_resize(m_host, w, h, sc);
            flush();
        }
    }

    u32 m_kind { KIND_CHROME };
    uint8_t* m_host { nullptr };
    UiFrameInfo m_info {};
    float m_scale { 1.0f };
    float m_last_w { 0.0f };
    float m_last_h { 0.0f };
    u32 m_last_cursor { 0u };
    QTimer m_tick_timer;
    QTimer m_flush_timer;
    bool m_flush_queued { false };
    bool m_in_flush { false };
    bool m_has_pending_move { false };
    QPointF m_pending_move_pos;
    Qt::KeyboardModifiers m_pending_move_mods;
};

// Transparent overlay widget painting active Chrome popovers/modals above
// Wayland DMA-BUF page subsurfaces (via WebContentView::add_floating_surface).
class DerpBirdRuneOverlayWidget final : public QWidget {
public:
    explicit DerpBirdRuneOverlayWidget(DerpBirdRuneWidget& source, QWidget* parent)
        : QWidget(parent)
        , m_source(&source)
    {
        setMouseTracking(true);
        setFocusPolicy(Qt::NoFocus);
        setContextMenuPolicy(Qt::PreventContextMenu);
        setAttribute(Qt::WA_TranslucentBackground, true);
        setAttribute(Qt::WA_NoSystemBackground, true);
        setAttribute(Qt::WA_OpaquePaintEvent, false);
        source.overlay_partner = this;
        hide();
    }

    void sync_overlays(QRect const& full_rect, UiFrameInfo const& info)
    {
        bool active = info.capture_input != 0 || info.overlay_count > 0;
        if (!active) {
            if (isVisible())
                hide();
            setProperty("derpbirdOverlayBounds", QVariant {});
            clearMask();
            return;
        }

        if (geometry() != full_rect)
            setGeometry(full_rect);

        QRegion region;
        QRect bounds;
        u32 count = qMin<u32>(info.overlay_count, 8u);
        for (u32 i = 0; i < count; ++i) {
            int x = static_cast<int>(std::floor(info.overlay_rects.data[i * 4 + 0]));
            int y = static_cast<int>(std::floor(info.overlay_rects.data[i * 4 + 1]));
            int w = static_cast<int>(std::ceil(info.overlay_rects.data[i * 4 + 2]));
            int h = static_cast<int>(std::ceil(info.overlay_rects.data[i * 4 + 3]));
            if (w <= 0 || h <= 0)
                continue;
            QRect r = QRect(x, y, w, h).intersected(rect());
            if (r.isEmpty())
                continue;
            region += r;
            QRect padded = r.adjusted(-28, -28, 28, 28).intersected(rect());
            bounds = bounds.isEmpty() ? padded : bounds.united(padded);
        }

        if (info.capture_input != 0) {
            clearMask();
            setProperty("derpbirdOverlayBounds", bounds.isEmpty() ? full_rect : bounds);
        } else {
            if (region.isEmpty()) {
                if (isVisible())
                    hide();
                setProperty("derpbirdOverlayBounds", QVariant {});
                return;
            }
            setMask(region);
            setProperty("derpbirdOverlayBounds", bounds);
        }

        setCursor(rune_cursor_to_qt(info.cursor));
        if (!isVisible())
            show();
        raise();
    }

protected:
    void paintEvent(QPaintEvent* ev) override
    {
        if (!m_source)
            return;
        m_source->sync_size_for_paint();
        QImage img = m_source->current_image();
        if (img.isNull())
            return;
        QPainter painter(this);
        painter.setRenderHint(QPainter::SmoothPixmapTransform, false);
        painter.setCompositionMode(QPainter::CompositionMode_SourceOver);
        painter.setClipRegion(ev->region(), Qt::IntersectClip);
        painter.drawImage(QPointF(0.0, 0.0), img);
    }

    void mouseMoveEvent(QMouseEvent* ev) override
    {
        if (m_source)
            m_source->forward_mouse_move(ev->position(), ev->modifiers());
        ev->accept();
    }

    void mousePressEvent(QMouseEvent* ev) override
    {
        if (m_source) {
            if (!m_source->hasFocus())
                m_source->setFocus(Qt::MouseFocusReason);
            m_source->forward_mouse_button(ev->position(), ev->button(), true, ev->modifiers());
        }
        ev->accept();
    }

    void mouseReleaseEvent(QMouseEvent* ev) override
    {
        if (m_source)
            m_source->forward_mouse_button(ev->position(), ev->button(), false, ev->modifiers());
        ev->accept();
    }

    void leaveEvent(QEvent* ev) override
    {
        if (m_source && !m_source->underMouse())
            m_source->forward_leave();
        QWidget::leaveEvent(ev);
    }

    void wheelEvent(QWheelEvent* ev) override
    {
        if (m_source)
            m_source->forward_wheel(ev->position(), *ev);
        ev->accept();
    }

    void keyPressEvent(QKeyEvent* ev) override
    {
        if (m_source)
            m_source->forward_key(ev, true);
        ev->accept();
    }

    void keyReleaseEvent(QKeyEvent* ev) override
    {
        if (m_source)
            m_source->forward_key(ev, false);
        ev->accept();
    }

private:
    QPointer<DerpBirdRuneWidget> m_source;
};

} // namespace Ladybird
