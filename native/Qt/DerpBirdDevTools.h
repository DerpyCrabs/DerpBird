#pragma once
#include <AK/JsonObject.h>
#include <AK/JsonValue.h>
#include <UI/Qt/DerpBirdRuneWidget.h>
#include <UI/Qt/StringUtils.h>
#include <UI/Qt/SystemAppearance.h>
#include <UI/Qt/Theme.h>
#include <UI/Qt/WebContentView.h>
#include <QByteArray>
#include <QImage>
#include <QPointer>
#include <QResizeEvent>
#include <QSettings>
#include <QSplitter>
#include <QTimer>
#include <QVBoxLayout>
#include <cmath>

namespace Ladybird {

// Keep the tools share independent of window size and Qt's size-hint stretch weights.
class DerpBirdDevToolsSplitter final : public QSplitter {
public:
    explicit DerpBirdDevToolsSplitter(QWidget* parent) : QSplitter(parent) { setOpaqueResize(true); }
    double fraction { 0.4 };
    bool leading { false };
    void apply_fraction()
    {
        if (count() != 2) return;
        int available = qMax(0, (orientation() == Qt::Vertical ? height() : width()) - handleWidth());
        int tools = qRound(available * fraction);
        setSizes(leading ? QList<int> { tools, available - tools } : QList<int> { available - tools, tools });
    }
protected:
    void resizeEvent(QResizeEvent* event) override { QSplitter::resizeEvent(event); apply_fraction(); }
};

class DerpBirdDevTools final : public QWidget {
public:
    DerpBirdDevTools(WebContentView& target, QWidget* parent, QSettings& settings)
        : QWidget(parent)
        , m_target(&target)
        , m_tab(target.parentWidget())
        , m_tab_layout(target.parentWidget()->layout())
        , m_window(parent)
        , m_settings(settings)
        , m_page_minimum(target.minimumSize())
    {
        setAttribute(Qt::WA_DeleteOnClose);
        setWindowTitle("Developer tools");
        m_save_preferences.setSingleShot(true);
        m_save_preferences.setInterval(250);
        connect(&m_save_preferences, &QTimer::timeout, this, [this] { m_settings.sync(); });

        m_ui = new DerpBirdRuneWidget(DerpBirdRuneWidget::KIND_DEVTOOLS, this);
        m_ui->setFocusPolicy(Qt::StrongFocus);
        auto* layout = new QVBoxLayout(this);
        layout->setContentsMargins(0, 0, 0, 0);
        layout->addWidget(m_ui);

        connect(&target, &QObject::destroyed, this, [this] { m_target = nullptr; close(); });
        connect(&SystemAppearance::the(), &SystemAppearance::interface_appearance_changed, this, [this] {
            publish_theme();
        });

        target.on_derpbird_devtools = [self = QPointer(this)](JsonValue const& packet) {
            if (self && self->m_ui)
                self->m_ui->push_json(0u, packet.serialized(), 16);
        };

        m_ui->on_command = [this](JsonObject const& cmd) {
            handle_command(cmd);
        };

        auto dock = settings.value("devtools/dock", "right").toString();
        set_dock(QStringList { "left", "right", "bottom", "window" }.contains(dock) ? dock : "right");
        publish_theme();
        bootstrap();
    }

    ~DerpBirdDevTools() override
    {
        save_geometry();
        m_settings.sync();
        // QWidget destroys the tab layout before emitting destroyed(). Its
        // children are still alive then, but the page must stay owned by the tab.
        if (!m_tab_layout || !m_target) return;
        stop_picker();
        // Restore the page before disposing the splitter, which owns its widgets.
        if (m_splitter && m_tab && m_target) {
            m_target->setParent(m_tab);
            m_target->setMinimumSize(m_page_minimum);
            delete m_tab_layout->replaceWidget(m_splitter, m_target);
            m_target->show();
            setParent(m_window);
            delete m_splitter;
        }
        m_target->on_derpbird_devtools = nullptr;
        JsonObject payload;
        payload.set("type"sv, "devtools.close"sv);
        m_target->derpbird_command("devtools"_string, AK::move(payload), [](auto) {});
    }

    bool is_docked() const { return m_dock != "window"; }
    Function<void()> on_dock_changed;

    void inspect(Optional<Web::UniqueNodeID> node = {})
    {
        show();
        window()->raise();
        window()->activateWindow();
        if (m_ui)
            m_ui->setFocus();
        if (node.has_value() && m_target) {
            JsonObject payload;
            payload.set("type"sv, "devtools.select"sv);
            payload.set("id"sv, String::number(node->value()));
            m_target->derpbird_command("devtools"_string, AK::move(payload), [](auto) {});
        }
    }

protected:
    void resizeEvent(QResizeEvent* event) override
    {
        QWidget::resizeEvent(event);
        if (m_ui)
            m_ui->setGeometry(rect());
    }

private:
    void bootstrap()
    {
        if (!m_target || !m_ui) return;
        JsonObject req;
        req.set("type"sv, "devtools.bootstrap"sv);
        m_target->derpbird_command("devtools"_string, AK::move(req), [self = QPointer(this)](ErrorOr<JsonValue> result) {
            if (!self || !self->m_ui) return;
            if (result.is_error()) {
                JsonObject err;
                err.set("error"sv, result.error().string_literal());
                self->m_ui->push_json(0u, err.serialized());
                return;
            }
            auto val = result.release_value();
            if (val.is_object()) {
                val.as_object().set("dock"sv, ak_string_from_qstring(self->m_dock));
                val.as_object().set("picking"sv, self->m_picking);
                val.as_object().set("dark"sv, Theme::is_dark());
                self->m_ui->push_json(0u, val.serialized());
            }
            // Inform target of initial panel ("Elements")
            if (self->m_target) {
                JsonObject panel_req;
                panel_req.set("type"sv, "devtools.panel"sv);
                panel_req.set("panel"sv, "Elements"sv);
                self->m_target->derpbird_command("devtools"_string, AK::move(panel_req), [](auto) {});
            }
        });
    }

    void handle_command(JsonObject const& cmd)
    {
        if (!m_target) return;
        auto type = cmd.get_string("type"sv);
        if (!type.has_value()) return;

        if (*type == "devtools.dock"sv) {
            auto position = cmd.get_string("position"sv);
            if (position.has_value() && position->is_one_of("left"sv, "right"sv, "bottom"sv, "window"sv))
                set_dock(qstring_from_ak_string(*position));
            return;
        }
        if (*type == "devtools.dismiss"sv) {
            QTimer::singleShot(0, this, [this] { close(); });
            return;
        }
        if (*type == "devtools.pick"sv) {
            if (m_picking) {
                stop_picker();
            } else {
                if (m_target->is_node_picker_active()) return;
                m_picking = true;
                publish_controls();
                m_target->start_node_picker([self = QPointer(this)](auto event) {
                    if (!self || !self->m_target || !self->m_picking) return;
                    using Type = DevTools::DevToolsDelegate::NodePickerEvent::Type;
                    if (event.type == Type::Hovered && event.node_id.has_value())
                        self->m_target->highlight_dom_node(*event.node_id, {});
                    if (event.type != Type::Picked && event.type != Type::Canceled) return;
                    QTimer::singleShot(0, self, [self, event] {
                        if (!self || !self->m_target) return;
                        self->stop_picker();
                        if (event.type == Type::Picked && event.node_id.has_value()) {
                            JsonObject refresh;
                            refresh.set("type"sv, "devtools.refresh"sv);
                            self->m_target->derpbird_command("devtools"_string, AK::move(refresh), [](auto) {});
                            self->inspect(event.node_id);
                        }
                    });
                });
                m_target->window()->raise();
                m_target->window()->activateWindow();
                m_target->setFocus();
            }
            return;
        }
        if (*type == "devtools.source"sv) {
            auto id = cmd.get_string("id"sv).value_or(String {});
            JsonObject payload = cmd;
            m_target->derpbird_command("devtools"_string, JsonValue { AK::move(payload) }, [self = QPointer(this), id](ErrorOr<JsonValue> result) {
                if (!self || !self->m_ui) return;
                JsonObject out;
                out.set("id"sv, id);
                if (result.is_error()) {
                    out.set("error"sv, result.error().string_literal());
                } else if (result.value().is_string()) {
                    out.set("text"sv, result.value().as_string());
                } else {
                    out.set("text"sv, result.value().serialized());
                }
                self->m_ui->push_json(2u, out.serialized());
            });
            return;
        }
        if (*type == "devtools.evaluate"sv) {
            JsonObject payload = cmd;
            m_target->derpbird_command("devtools"_string, JsonValue { AK::move(payload) }, [self = QPointer(this)](ErrorOr<JsonValue> result) {
                if (!self || !self->m_ui) return;
                JsonObject out;
                if (result.is_error()) {
                    out.set("error"sv, result.error().string_literal());
                } else if (result.value().is_string()) {
                    out.set("text"sv, result.value().as_string());
                } else {
                    out.set("text"sv, result.value().serialized());
                }
                self->m_ui->push_json(4u, out.serialized());
            });
            return;
        }
        if (*type == "devtools.response"sv) {
            auto id = cmd.get_string("id"sv).value_or(String {});
            if (!id.is_empty())
                fetch_response_chunk(id, 0, QByteArray {});
            return;
        }
        // Forward remaining commands (devtools.panel, devtools.select, devtools.clearHighlight, devtools.clear, devtools.refresh)
        JsonObject payload = cmd;
        m_target->derpbird_command("devtools"_string, JsonValue { AK::move(payload) }, [self = QPointer(this)](ErrorOr<JsonValue> result) {
            if (result.is_error() && self && self->m_ui) {
                JsonObject err;
                err.set("error"sv, result.error().string_literal());
                self->m_ui->push_json(0u, err.serialized());
            }
        });
    }

    void fetch_response_chunk(String id, size_t offset, QByteArray accum)
    {
        if (!m_target || !m_ui) return;
        JsonObject payload;
        payload.set("type"sv, "devtools.response"sv);
        payload.set("id"sv, id);
        payload.set("offset"sv, static_cast<u64>(offset));
        m_target->derpbird_command("devtools"_string, JsonValue { AK::move(payload) },
            [self = QPointer(this), id, offset, accum = std::move(accum)](ErrorOr<JsonValue> result) mutable {
                if (!self || !self->m_ui) return;
                if (result.is_error()) {
                    JsonObject out;
                    out.set("id"sv, id);
                    out.set("error"sv, result.error().string_literal());
                    self->m_ui->push_json(3u, out.serialized());
                    return;
                }
                auto const& val = result.value();
                if (val.is_string()) {
                    JsonObject out;
                    out.set("id"sv, id);
                    out.set("body"sv, val.as_string());
                    self->m_ui->push_json(3u, out.serialized());
                    return;
                }
                if (val.is_object()) {
                    auto const& obj = val.as_object();
                    if (auto text = obj.get_string("text"sv); text.has_value()) {
                        auto sv = text->bytes_as_string_view();
                        accum.append(sv.characters_without_null_termination(), static_cast<qsizetype>(sv.length()));
                        bool complete = obj.get_bool("complete"sv).value_or(true);
                        if (!complete && !sv.is_empty()) {
                            self->fetch_response_chunk(id, offset + sv.length(), std::move(accum));
                            return;
                        }
                        JsonObject out;
                        out.set("id"sv, id);
                        out.set("body"sv, String::from_utf8_with_replacement_character({ accum.constData(), static_cast<size_t>(accum.size()) }, String::WithBOMHandling::No));
                        self->m_ui->push_json(3u, out.serialized());
                        return;
                    }
                    if (obj.get_string("encoding"sv) == "base64"sv) {
                        auto mime = obj.get_string("mimeType"sv).value_or("image/png"_string);
                        auto b64 = obj.get_string("data"sv).value_or(String {});
                        auto bytes_count = obj.get_integer<i64>("bytes"sv).value_or(0);
                        auto sv = b64.bytes_as_string_view();
                        QByteArray raw = QByteArray::fromBase64(QByteArray::fromRawData(sv.characters_without_null_termination(), static_cast<qsizetype>(sv.length())));
                        QImage img = QImage::fromData(raw);
                        JsonObject out;
                        out.set("id"sv, id);
                        if (img.isNull()) {
                            out.set("error"sv, "Unable to decode this image response."sv);
                        } else {
                            u64 key = derpbird_fnv1a_64(id.bytes_as_string_view());
                            if (key == 0) key = 1;
                            self->m_ui->set_image(key, img);
                            JsonObject img_obj;
                            img_obj.set("mimeType"sv, mime);
                            img_obj.set("bytes"sv, bytes_count);
                            img_obj.set("width"sv, img.width());
                            img_obj.set("height"sv, img.height());
                            img_obj.set("key"sv, key);
                            out.set("image"sv, AK::move(img_obj));
                        }
                        self->m_ui->push_json(3u, out.serialized());
                        return;
                    }
                }
                JsonObject out;
                out.set("id"sv, id);
                out.set("body"sv, val.serialized());
                self->m_ui->push_json(3u, out.serialized());
            });
    }

    void save_geometry()
    {
        if (m_dock == "window")
            m_settings.setValue("devtools/windowGeometry", saveGeometry());
    }

    void publish_theme()
    {
        if (!m_ui) return;
        JsonObject packet;
        packet.set("dark"sv, Theme::is_dark());
        m_ui->push_json(1u, packet.serialized());
    }

    void publish_controls()
    {
        if (!m_ui) return;
        JsonObject packet;
        packet.set("dock"sv, ak_string_from_qstring(m_dock));
        packet.set("picking"sv, m_picking);
        m_ui->push_json(0u, packet.serialized());
    }

    void stop_picker()
    {
        if (!m_picking) return;
        m_picking = false;
        if (m_target) m_target->stop_node_picker();
        publish_controls();
    }

    void set_dock(QString const& position)
    {
        if (!m_target || !m_tab || !m_tab_layout || position == m_dock) return;
        save_geometry();
        m_dock = position;
        if (!m_splitter) {
            m_splitter = new DerpBirdDevToolsSplitter(m_tab);
            m_splitter->setChildrenCollapsible(false);
            m_splitter->setHandleWidth(5);
            connect(m_splitter, &QSplitter::splitterMoved, this, [this] {
                if (m_dock == "window" || m_splitter->count() != 2) return;
                auto sizes = m_splitter->sizes();
                int total = sizes[0] + sizes[1];
                if (total <= 0) return;
                m_splitter->fraction = static_cast<double>(sizes[m_dock == "left" ? 0 : 1]) / total;
                m_settings.setValue("devtools/fraction/" + m_dock, m_splitter->fraction);
                m_save_preferences.start();
                m_target->push_viewport_size();
            });
            m_splitter->setStyleSheet("QSplitter::handle { background: #383c40; }");
            delete m_tab_layout->replaceWidget(m_target, m_splitter);
            m_splitter->addWidget(m_target);
        }
        if (position == "window") {
            setParent(m_window, Qt::Window);
            resize(1100, 720);
            restoreGeometry(m_settings.value("devtools/windowGeometry").toByteArray());
            m_target->setMinimumSize(m_page_minimum);
        } else {
            setParent(m_splitter, Qt::Widget);
            m_splitter->setOrientation(position == "bottom" ? Qt::Vertical : Qt::Horizontal);
            m_splitter->insertWidget(position == "left" ? 0 : 1, this);
            setMinimumSize(360, 180);
            m_target->setMinimumSize(120, 100);
            auto fraction = m_settings.value("devtools/fraction/" + position, 0.4).toDouble();
            m_splitter->fraction = std::isfinite(fraction) && fraction > 0 && fraction < 1 ? fraction : 0.4;
            m_splitter->leading = position == "left";
            m_splitter->apply_fraction();
        }
        m_splitter->show();
        m_target->show();
        show();
        if (on_dock_changed)
            on_dock_changed();
        m_settings.setValue("devtools/dock", position);
        m_settings.sync();
        publish_controls();
    }

    QPointer<WebContentView> m_target;
    QPointer<QWidget> m_tab;
    QPointer<QLayout> m_tab_layout;
    QPointer<QWidget> m_window;
    QPointer<DerpBirdDevToolsSplitter> m_splitter;
    QTimer m_save_preferences;
    QSettings& m_settings;
    QSize m_page_minimum;
    QString m_dock;
    bool m_picking { false };
    DerpBirdRuneWidget* m_ui {};
};

}
