#pragma once

#include <QPointF>
#include <QRect>
#include <QRegion>
#include <QtMath>

namespace Ladybird {

// Only complete backing-store pixels are guaranteed to be hidden by a native
// surface. At fractional scale the QWidget origin can cut through an edge pixel.
inline QRect fully_covered_surface_pixels(QRect rect, QPointF widget_device_origin)
{
    auto left = qCeil(qCeil(widget_device_origin.x() + rect.x()) - widget_device_origin.x());
    auto top = qCeil(qCeil(widget_device_origin.y() + rect.y()) - widget_device_origin.y());
    auto right = qFloor(qFloor(widget_device_origin.x() + rect.x() + rect.width()) - widget_device_origin.x());
    auto bottom = qFloor(qFloor(widget_device_origin.y() + rect.y() + rect.height()) - widget_device_origin.y());
    return { left, top, qMax(0, right - left), qMax(0, bottom - top) };
}

// Expand damaged pixels to whole widget coordinates. The opposite rounding
// applies to coverage, where only completely hidden pixels can be skipped.
inline QRect widget_damage_rect(int left, int top, int right, int bottom, double scale)
{
    int x = qFloor(left / scale);
    int y = qFloor(top / scale);
    return { x, y, qCeil(right / scale) - x, qCeil(bottom / scale) - y };
}

inline QRegion exposed_page_background(QRect widget, QRect surface_pixels, QPointF origin, double scale)
{
    auto covered = fully_covered_surface_pixels(surface_pixels, origin);
    int left = qCeil(covered.x() / scale);
    int top = qCeil(covered.y() / scale);
    int right = qFloor((covered.x() + covered.width()) / scale);
    int bottom = qFloor((covered.y() + covered.height()) / scale);
    if (left >= right || top >= bottom)
        return QRegion(widget);
    return QRegion(widget) - QRect(left, top, right - left, bottom - top);
}

}
