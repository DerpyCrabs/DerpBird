import type { BrowserSnapshot, Tab, SplitView } from './protocol';
import type { ShellController } from './controller';
import { canDropTab, tabDropPlacement, type TabPlacement } from './tab-tree';

export function splitFor(browser: BrowserSnapshot, tabId: string | undefined | null) {
  return browser.splits?.find(split => split.firstTabId === tabId || split.secondTabId === tabId);
}

/** Place each pair at its first encountered member, retaining its page order. */
export function tabUnits(browser: BrowserSnapshot): { id: string; tabs: readonly Tab[] }[] {
  if (!browser.splits?.length) return browser.tabs.map(tab => ({ id: tab.id, tabs: [tab] }));
  const pairs = new Map<string, SplitView>();
  for (const split of browser.splits) {
    pairs.set(split.firstTabId, split);
    pairs.set(split.secondTabId, split);
  }
  const byId = new Map(browser.tabs.map(tab => [tab.id, tab]));
  const units: { id: string; tabs: readonly Tab[] }[] = [];
  const emitted = new Set<SplitView>();
  for (const tab of browser.tabs) {
    const split = pairs.get(tab.id);
    if (!split) units.push({ id: tab.id, tabs: [tab] });
    else if (!emitted.has(split)) {
      units.push({ id: `split:${split.id}`, tabs: [byId.get(split.firstTabId)!, byId.get(split.secondTabId)!] });
      emitted.add(split);
    }
  }
  return units;
}

function tabLayout(browser: BrowserSnapshot) {
  const pinned = [], regular = [];
  const parents = new Set<string>();
  const groupEnd = new Set<string>();
  for (const [index, tab] of browser.tabs.entries()) {
    if (!tab.parentId) continue;
    parents.add(tab.parentId);
    if (browser.tabs[index + 1]?.parentId !== tab.parentId) groupEnd.add(tab.id);
  }
  for (const unit of tabUnits(browser)) {
    if (unit.tabs[0]!.pinned) pinned.push(unit);
    else regular.push(unit);
  }
  return { pinned, regular, parents, groupEnd };
}

// Shell interactions republish the same immutable browser snapshot.
const layouts = new WeakMap<BrowserSnapshot, ReturnType<typeof tabLayout>>();
export function shellTabLayout(browser: BrowserSnapshot) {
  let layout = layouts.get(browser);
  if (!layout) {
    layout = tabLayout(browser);
    layouts.set(browser, layout);
  }
  return layout;
}

export function splitEdge(x: number, y: number, width: number, height: number): 'left' | 'right' | 'top' | 'bottom' | undefined {
  if (width <= 0 || height <= 0 || x < 0 || y < 0 || x > width || y > height) return;
  const distances = [x / width, (width - x) / width, y / height, (height - y) / height];
  const nearest = Math.min(...distances);
  return nearest <= .25 ? (['left', 'right', 'top', 'bottom'] as const)[distances.indexOf(nearest)] : undefined;
}
export const splitRatio = (position: number, length: number) => Math.max(.2, Math.min(.8, (position - 3) / Math.max(1, length - 6)));

export type DragPoint = Pick<PointerEvent, 'clientX' | 'clientY'>;
export type TabDragPreview = {
  target(event: DragPoint): { tabId?: string; placement: TabPlacement };
  dispose(settle?: boolean | 'cancel'): void;
};
type BeginTabDragPreview = (id: string, x: number, y: number, incoming?: Tab) => TabDragPreview | undefined;

/** Own the whole gesture, including grouping, without relying on pointer capture
 * (not implemented by every supported engine). The temporary page overlay gives
 * the shell native input ownership before a pointer leaves the tab strip. */
export function observeSplitInteractions(document: Document, controller: Pick<ShellController, 'state' | 'send'>, beginPreview?: BeginTabDragPreview, moveToWorkspace?: (tabId: string, workspaceId: string) => void) {
  const window = document.defaultView!;
  const content = document.getElementById('content-surface');
  const overlay = document.querySelector<HTMLElement>('.split-drag-surface');
  if (!content || !overlay) return () => {};
  type Drag = { pointer: number; x: number; y: number; tabId: string; started: boolean; layout: string };
  let drag: Drag | undefined;
  let preview: TabDragPreview | undefined;
  let resize: { pointer: number; split: SplitView; ratio: number } | undefined;
  let suppressClick = false;
  let frame: number | undefined;
  const clearMarkers = () => document.querySelectorAll('[data-drop]').forEach(node => node.removeAttribute('data-drop'));
  let openedWorkspaceMenu = false;
  const reset = () => {
    if (openedWorkspaceMenu)
      document.querySelector<HTMLButtonElement>('[data-workspace-trigger][aria-expanded="true"]')?.click();
    openedWorkspaceMenu = false;
    document.body.classList.remove('tab-dragging');
    preview?.dispose(); preview = undefined;
    drag = undefined; resize = undefined;
    overlay.hidden = true; overlay.removeAttribute('data-edge'); overlay.removeAttribute('data-detach'); clearMarkers();
    if (frame !== undefined) window.cancelAnimationFrame(frame);
    frame = undefined;
  };
  const layoutKey = () => JSON.stringify(controller.state().chromeLayout ?? controller.state().layout);
  const down = (event: PointerEvent) => {
    if (event.button !== 0 || !(event.target instanceof window.Element)) return;
    suppressClick = false;
    const divider = event.target.closest('.split-divider');
    if (divider) {
      const split = splitFor(controller.state().browser, divider.getAttribute('data-tab-id'));
      if (!split) return;
      event.preventDefault();
      resize = { pointer: event.pointerId, split, ratio: split.ratio };
      overlay.hidden = false;
      return;
    }
    const tab = event.target.closest<HTMLElement>('[role=tab]');
    if (!tab?.dataset.tabId) return;
    drag = { pointer: event.pointerId, x: event.clientX, y: event.clientY, tabId: tab.dataset.tabId, started: false, layout: layoutKey() };
  };
  const targetAt = (event: DragPoint) => {
    const row = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('.tab');
    const tabId = row?.querySelector<HTMLElement>('[data-tab-id]')?.dataset.tabId;
    const rect = row?.getBoundingClientRect();
    const vertical = controller.state().layout === 'vertical';
    const placement = rect ? tabDropPlacement(vertical ? event.clientY - rect.top : event.clientX - rect.left, vertical ? rect.height : rect.width) : 'after';
    return { row, tabId, placement };
  };
  // Qt owns the drag image outside the source window. Use the same stationary
  // hit boxes and projection as a local drag, including the final drop point.
  let external: { id: string; preview?: TabDragPreview } | undefined;
  const clearExternal = () => {
    if (!external) return;
    external.preview?.dispose();
    external = undefined;
    clearMarkers();
  };
  const externalDrag = (event: Event) => {
    const { tabId, pinned, x, y, dropped } = (event as CustomEvent<{
      tabId?: string; pinned: boolean; x: number; y: number; dropped: boolean;
    }>).detail;
    if (!tabId) { clearExternal(); return; }
    const browser = controller.state().browser;
    const point = { clientX: x, clientY: y };
    const local = browser.tabs.find(tab => tab.id === tabId);
    if (external?.id !== tabId) {
      clearExternal();
      const incoming: Tab = local ?? {
        id: tabId, pinned, private: browser.tabs[0]?.private ?? false,
        title: '', url: '', loading: false, canGoBack: false, canGoForward: false, audible: false, muted: false,
      };
      external = { id: tabId, preview: beginPreview?.(tabId, x, y, incoming) };
    }
    clearMarkers();
    const target = external.preview ? external.preview.target(point) : targetAt(point);
    const anchor = browser.tabs.find(tab => tab.id === target.tabId);
    if (anchor && anchor.id !== tabId && anchor.pinned === pinned && !(pinned && target.placement === 'inside')) {
      if (dropped) controller.send({ type: 'tab.tree-move', tabId, targetId: anchor.id, placement: target.placement });
      else if ('row' in target && target.row instanceof window.HTMLElement) target.row.dataset.drop = target.placement;
    }
    if (dropped) clearExternal();
  };
  // Keep the implicit mouse grab until release when there is no other
  // window to receive a native drag. Wayland reports both Escape and a
  // desktop drop as a cancelled native drag.
  const needsNativeDrag = () => controller.state().browser.windowInfo?.open.some(win => !win.current);
  const outside = (event: PointerEvent, margin = 0) => window.innerWidth > 0 && window.innerHeight > 0
    && (event.clientX < -margin || event.clientY < -margin || event.clientX >= window.innerWidth + margin || event.clientY >= window.innerHeight + margin);
  const pageDrop = (event: PointerEvent, browser: BrowserSnapshot, tabId: string, hit: Element | null) => {
    const rect = content.getBoundingClientRect();
    const x = event.clientX - rect.left, y = event.clientY - rect.top;
    const source = browser.tabs.find(tab => tab.id === tabId);
    if (!source) return;
    const externalDrop = outside(event);
    const edge = externalDrop ? undefined : splitEdge(x, y, rect.width, rect.height);
    if (edge) {
      const active = browser.tabs.find(tab => tab.id === browser.activeTabId);
      return active && active !== source && !source.pinned && !active.pinned && source.private === active.private ? edge : undefined;
    }
    // A parent takes its children with it. Leave at least one tab behind.
    const center = hit === overlay && x > 0 && x < rect.width && y > 0 && y < rect.height;
    if ((center || externalDrop) && browser.tabs.some(tab => tab.id !== tabId && tab.parentId !== tabId))
      return 'detach';
  };
  const move = (event: PointerEvent) => {
    if (resize && event.pointerId === resize.pointer) {
      const rect = content.getBoundingClientRect();
      resize.ratio = resize.split.axis === 'horizontal' ? splitRatio(event.clientX - rect.left, rect.width) : splitRatio(event.clientY - rect.top, rect.height);
      if (frame === undefined) frame = window.requestAnimationFrame(() => {
        frame = undefined;
        if (resize) controller.send({ type: 'split.resize', tabId: resize.split.firstTabId, ratio: resize.ratio });
      });
      return;
    }
    if (!drag || drag.pointer !== event.pointerId) return;
    if (drag.layout !== layoutKey()) { reset(); return; }
    if (!drag.started && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 5) return;
    if (!drag.started) {
      preview = beginPreview?.(drag.tabId, drag.x, drag.y);
      document.body.classList.add('tab-dragging');
    }
    drag.started = true; suppressClick = true; overlay.hidden = false;
    event.preventDefault(); clearMarkers();
    if (outside(event, 16) && needsNativeDrag()) {
      const tabId = drag.tabId;
      reset();
      controller.send({ type: 'tab.drag-out', tabId });
      return;
    }
    const browser = controller.state().browser;
    const hit = document.elementFromPoint(event.clientX, event.clientY);
    const trigger = hit?.closest<HTMLButtonElement>('[data-workspace-trigger]');
    if (moveToWorkspace && trigger && trigger.getAttribute('aria-expanded') !== 'true') {
      openedWorkspaceMenu = true;
      trigger.click();
    }
    const workspaceTarget = moveToWorkspace && hit?.closest<HTMLElement>('[data-workspace-id]');
    if (workspaceTarget && workspaceTarget.dataset.workspaceId !== browser.workspaces?.active)
      workspaceTarget.dataset.drop = 'workspace';
    const drop = workspaceTarget ? undefined : pageDrop(event, browser, drag.tabId, hit);
    overlay.toggleAttribute('data-detach', drop === 'detach');
    if (drop && drop !== 'detach') overlay.dataset.edge = drop; else overlay.removeAttribute('data-edge');
    if (preview) { preview.target(event); return; }
    const target = targetAt(event);
    if (target.tabId && canDropTab(browser.tabs, drag.tabId, target.tabId, target.placement)) target.row!.dataset.drop = target.placement;
  };
  const up = (event: PointerEvent) => {
    if (resize && event.pointerId === resize.pointer) {
      controller.send({ type: 'split.resize', tabId: resize.split.firstTabId, ratio: resize.ratio });
      reset(); return;
    }
    if (!drag || drag.pointer !== event.pointerId) return;
    if (drag.layout !== layoutKey()) { reset(); return; }
    if (drag.started) {
      const browser = controller.state().browser;
      const hit = document.elementFromPoint(event.clientX, event.clientY);
      if (moveToWorkspace && hit?.closest('[data-workspace-trigger], .haz-workspace-menu')) {
        const id = hit.closest<HTMLElement>('[data-workspace-id]')?.dataset.workspaceId;
        if (id && id !== browser.workspaces?.active) moveToWorkspace(drag.tabId, id);
        reset(); return;
      }
      const edge = pageDrop(event, browser, drag.tabId, hit);
      if (edge === 'detach') {
        controller.send({ type: 'tab.move-to-window', tabId: drag.tabId });
        reset(); return;
      }
      const target = preview ? preview.target(event) : targetAt(event);
      if (edge && browser.activeTabId) controller.send({ type: 'tab.split', tabId: drag.tabId, targetId: browser.activeTabId, edge });
      else if (target.tabId && canDropTab(browser.tabs, drag.tabId, target.tabId, target.placement)) controller.send({ type: 'tab.tree-move', tabId: drag.tabId, targetId: target.tabId, placement: target.placement });
      else if (!preview && document.elementFromPoint(event.clientX, event.clientY)?.closest('.tabs') && !target.tabId) {
        const last = browser.tabs.findLast(tab => !tab.parentId && tab.id !== drag!.tabId);
        if (last && canDropTab(browser.tabs, drag.tabId, last.id, 'after')) controller.send({ type: 'tab.tree-move', tabId: drag.tabId, targetId: last.id, placement: 'after' });
      }
      preview?.dispose(!edge); preview = undefined;
    }
    reset();
  };
  const click = (event: MouseEvent) => {
    const suppress = suppressClick;
    suppressClick = false;
    if (suppress && event.target instanceof window.Element && event.target.closest('.tab-unit')) {
      event.preventDefault(); event.stopImmediatePropagation();
    }
  };
  const key = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && (drag || resize)) {
      if (resize) controller.send({ type: 'split.resize', tabId: resize.split.firstTabId, ratio: resize.split.ratio });
      preview?.dispose('cancel'); preview = undefined;
      event.preventDefault(); reset(); return;
    }
    if (!(event.target instanceof window.Element) || !event.target.closest('.split-divider')) return;
    const split = splitFor(controller.state().browser, controller.state().browser.activeTabId);
    if (!split) return;
    const keys = split.axis === 'horizontal' ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown'];
    if (![...keys, 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const ratio = event.key === 'Home' ? .2 : event.key === 'End' ? .8 : Math.max(.2, Math.min(.8, split.ratio + (event.key === keys[0] ? -.05 : .05)));
    controller.send({ type: 'split.resize', tabId: split.firstTabId, ratio });
  };
  // A pinned tab's favicon is an image. Its native drag would cancel our
  // pointer stream before the first preview frame.
  const nativeDrag = (event: DragEvent) => {
    if (beginPreview && drag) event.preventDefault();
  };
  const leaveWindow = (event: PointerEvent) => {
    if (!drag?.started || event.pointerId !== drag.pointer || !(event.buttons & 1)) return;
    if (window.innerWidth <= 0 || window.innerHeight <= 0 || !needsNativeDrag()) return;
    const tabId = drag.tabId;
    reset();
    controller.send({ type: 'tab.drag-out', tabId });
  };
  window.addEventListener('derpbird-external-tab-drag', externalDrag);
  document.addEventListener('dragstart', nativeDrag);
  document.addEventListener('pointerdown', down, true);
  document.addEventListener('pointermove', move);
  document.addEventListener('pointerup', up);
  document.addEventListener('pointercancel', reset);
  document.documentElement.addEventListener('pointerleave', leaveWindow);
  document.addEventListener('click', click, true);
  document.addEventListener('keydown', key);
  window.addEventListener('blur', reset);
  return () => {
    reset();
    clearExternal();
    window.removeEventListener('derpbird-external-tab-drag', externalDrag);
    document.removeEventListener('dragstart', nativeDrag);
    document.removeEventListener('pointerdown', down, true); document.removeEventListener('pointermove', move);
    document.removeEventListener('pointerup', up); document.removeEventListener('pointercancel', reset);
    document.documentElement.removeEventListener('pointerleave', leaveWindow);
    document.removeEventListener('click', click, true); document.removeEventListener('keydown', key);
    window.removeEventListener('blur', reset);
  };
}
