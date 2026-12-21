#pragma once

#include <AK/JsonArray.h>
#include <AK/JsonObject.h>
#include <QEvent>
#include <QPointer>
#include <UI/Qt/BrowserWindow.h>
#include <UI/Qt/DerpBirdRuneWidget.h>
#include <UI/Qt/RemoteDownloads.h>
#include <UI/Qt/Tab.h>
#include <UI/Qt/TabBar.h>
#include <UI/Qt/Theme.h>
#include <UI/Qt/WebContentView.h>

namespace Ladybird {

class DerpBirdAppDownloads final : public QObject, private RemoteDownloadsObserver {
public:
    DerpBirdAppDownloads(BrowserWindow& window, QWidget& host)
        : QObject(&host)
        , m_window(window)
        , m_host(host)
    {
        host.installEventFilter(this);
        connect(&m_window.tab_widget(), &TabWidget::current_tab_changed, this, [this] {
            if (m_surface && m_surface->isVisible())
                layout();
        });
    }

    ~DerpBirdAppDownloads() override
    {
        detach_overlay();
    }

private:
    void download_added(RemoteDownloads::Download const& file) override
    {
        auto* tab = m_window.current_tab();
        if (!tab || !tab->is_loaded() || file.source_view_id != tab->view().view_id())
            return;
        m_visible.append(file.id);
        if (!m_surface) {
            m_surface = new DerpBirdRuneWidget(DerpBirdRuneWidget::KIND_APP_DOWNLOADS, &m_host);
            m_surface->setFocusPolicy(Qt::ClickFocus);
            m_surface->setAttribute(Qt::WA_TranslucentBackground, true);
            m_surface->on_command = [this](JsonObject const& data) {
                auto type = data.get_string("type"sv);
                if (type == "downloads.dismiss"sv) {
                    auto id = data.get_string("id"sv);
                    if (id.has_value()) {
                        if (auto number = id->to_number<u64>(); number.has_value())
                            dismiss(*number);
                    }
                }
            };
        }
        layout();
        publish();
    }

    void download_updated(RemoteDownloads::Download const& file) override
    {
        if (m_visible.contains_slow(file.id))
            publish();
    }

    void download_removed(u64 id, WebView::IsPrivate) override { dismiss(id); }

    void dismiss(u64 id)
    {
        if (!m_visible.remove_first_matching([&](auto value) { return value == id; }))
            return;
        layout();
        publish();
    }

    void publish()
    {
        if (!m_surface)
            return;
        JsonArray rows;
        using Status = WebView::FileDownloader::DownloadStatus;
        for (auto id : m_visible) {
            auto file = RemoteDownloads::the().download(id);
            if (!file.has_value())
                continue;
            JsonObject row;
            row.set("id"sv, String::number(id));
            row.set("name"sv, String::from_utf8_with_replacement_character(file->destination.basename(), String::WithBOMHandling::No));
            row.set("received"sv, file->downloaded_size);
            if (file->total_size.has_value())
                row.set("total"sv, *file->total_size);
            switch (file->status) {
            case Status::InProgress: row.set("status"sv, "Downloading"sv); break;
            case Status::Completed: row.set("status"sv, "Finished"sv); break;
            case Status::Paused: row.set("status"sv, "Paused"sv); break;
            case Status::Failed: row.set("status"sv, "Failed"sv); break;
            case Status::Canceled: row.set("status"sv, "Canceled"sv); break;
            }
            rows.must_append(move(row));
        }
        JsonObject state;
        state.set("rows"sv, move(rows));
        state.set("theme"sv, Theme::is_dark() ? "dark"sv : "light"sv);
        auto serialized = state.serialized();
        m_surface->push_json_now(9u, serialized);
    }

    bool eventFilter(QObject* object, QEvent* event) override
    {
        if (object == &m_host && event->type() == QEvent::Resize)
            layout();
        return false;
    }

    void detach_overlay()
    {
        if (m_overlay_view && m_surface)
            m_overlay_view->remove_floating_surface(*m_surface);
        m_overlay_view = nullptr;
    }

    void layout()
    {
        if (!m_surface)
            return;
        if (m_visible.is_empty()) {
            detach_overlay();
            m_surface->hide();
            return;
        }
        int width = qBound(1, m_host.width() - 16, 320);
        int height = qBound(1, static_cast<int>(m_visible.size()) * 76, qMax(1, m_host.height() - 16));
        m_surface->setGeometry(qMax(0, m_host.width() - width - 8), 8, width, height);
        auto* tab = m_window.current_tab();
        auto* view = tab && tab->is_loaded() ? &tab->view() : nullptr;
        if (view != m_overlay_view) {
            detach_overlay();
            m_overlay_view = view;
            if (m_overlay_view)
                m_overlay_view->add_floating_surface(*m_surface);
        }
        m_surface->show();
        m_surface->raise();
    }

    BrowserWindow& m_window;
    QWidget& m_host;
    DerpBirdRuneWidget* m_surface { nullptr };
    QPointer<WebContentView> m_overlay_view;
    Vector<u64> m_visible;
};

}
