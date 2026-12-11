import type { Command, SurfaceRect } from './protocol';

export function surfaceRect(rect: Pick<DOMRect, 'left' | 'top' | 'right' | 'bottom'>, inset = 0, rounding: 'inside' | 'cover' = 'inside'): SurfaceRect {
  const start = rounding === 'cover' ? Math.floor : Math.ceil;
  const end = rounding === 'cover' ? Math.ceil : Math.floor;
  const x = Math.max(0, start(rect.left + inset));
  const y = Math.max(0, start(rect.top + inset));
  return { x, y, width: Math.max(0, end(rect.right - inset) - x), height: Math.max(0, end(rect.bottom - inset) - y) };
}

const autoHideOverlaySelector = '.shell.auto-hide-chrome.chrome-revealed > .navigation, .shell.auto-hide-chrome.chrome-revealed > .tabs, .shell.auto-hide-chrome.chrome-revealed > #sidebar-resize';
const overlaySelector = `.address-suggestions, .browser-menu, .tab-menu, .chrome-menu, .shell-submenu, .find-bar, .error, .style-manager, .blocking-log, .credential-autofill, .workspace-popover, .haz-workspace-menu, .split-divider, .chrome-edge-trigger, ${autoHideOverlaySelector}`;
const captureSelector = '#downloads-popover:not([hidden]), dialog[open], .shell-overlay-exit, .shell.auto-hide-chrome[data-chrome-animating="true"], [data-internal-page], .split-drag-surface:not([hidden])';
const surfaceSelector = `#downloads-popover, ${overlaySelector}, dialog, .shell-overlay-exit, #content-surface, .split-drag-surface, .navigation, .tabs, #sidebar-resize`;

/** Coalesce geometry changes into one update per frame; no idle polling. */
export function observeViewport(document: Document, send: (command: Command) => void, connected: () => boolean) {
  const window = document.defaultView!;
  const content = document.getElementById('content-surface');
  if (!content) return () => {};
  const shell = content.closest('.shell');
  let frame: number | undefined;
  let previous = '';
  let disposed = false;
  const overlayBounds = (element: Element): Pick<DOMRect, 'left' | 'top' | 'right' | 'bottom'> => {
    // Auto-hide panels animate via CSS transform; report their untransformed layout box so
    // the slide-in/slide-out animation is never clipped or dropped when starting off-screen.
    if (element.matches(autoHideOverlaySelector) && element instanceof window.HTMLElement && element.offsetWidth > 0 && element.offsetHeight > 0) {
      let left = 0;
      let top = 0;
      let current: HTMLElement | null = element;
      while (current) {
        left += current.offsetLeft - current.scrollLeft;
        top += current.offsetTop - current.scrollTop;
        current = current.offsetParent as HTMLElement | null;
      }
      return { left, top, right: left + element.offsetWidth, bottom: top + element.offsetHeight };
    }
    return element.getBoundingClientRect();
  };
  const publish = () => {
    frame = undefined;
    if (disposed || !connected()) return;
    // The page is below the transparent shell: cover fractional edges instead of
    // leaving an uncovered strip between the toolbar and the native surface.
    const rect = surfaceRect(content.getBoundingClientRect(), 0, 'cover');
    // Input capture raises the transparent shell above the native page. Keep
    // the entire page painted, including behind rounded dialog corners/shadows.
    const captureInput = !!document.querySelector(captureSelector);
    const overlays = captureInput ? [] : Array.from(document.querySelectorAll(overlaySelector), element => surfaceRect(overlayBounds(element))).filter(box => box.width > 0 && box.height > 0);
    const command = { type: 'shell.viewport', rect, overlays, ...(captureInput ? { captureInput: true } : {}) } as const;
    const serialized = JSON.stringify(command);
    if (serialized === previous) return;
    previous = serialized;
    send(command);
  };
  const schedule = () => {
    if (!disposed && frame === undefined) frame = window.requestAnimationFrame(publish);
  };
  const resize = new window.ResizeObserver(schedule);
  resize.observe(content);
  resize.observe(document.documentElement);
  const observed = new Set<Element>();
  const syncSurfaces = () => {
    const next = new Set(document.querySelectorAll(surfaceSelector));
    for (const element of observed) if (!next.has(element)) { resize.unobserve(element); observed.delete(element); }
    for (const element of next) if (!observed.has(element)) { resize.observe(element); observed.add(element); }
  };
  const containsSurface = (node: Node) => node instanceof window.Element &&
    (node.matches(surfaceSelector) || !!node.querySelector(surfaceSelector));
  const mutations = new window.MutationObserver(records => {
    const structural = records.some(record => record.type === 'childList' &&
      [...record.addedNodes, ...record.removedNodes].some(containsSurface));
    // A layout switch can move the page without changing its measured size.
    const shellLayoutChanged = records.some(record => record.type === 'attributes' &&
      record.target === shell);
    const geometry = records.some(record => record.type === 'attributes' &&
      (observed.has(record.target as Element) || (record.attributeName !== 'style' && (record.target as Element).matches(surfaceSelector))));
    if (shellLayoutChanged || structural || geometry) { syncSurfaces(); schedule(); }
  });
  mutations.observe(document.body, { attributes: true, attributeFilter: ['class', 'style', 'open', 'hidden', 'data-internal-page', 'data-chrome-animating'], childList: true, subtree: true });
  syncSurfaces();
  window.addEventListener('resize', schedule);
  schedule();
  return () => {
    disposed = true;
    resize.disconnect(); mutations.disconnect();
    window.removeEventListener('resize', schedule);
    if (frame !== undefined) window.cancelAnimationFrame(frame);
  };
}
