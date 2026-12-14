import type { ShellController } from '../../browser/controller';
import { canDropTab, projectTabMove, tabDropPlacement, type TabPlacement } from '../../browser/tab-tree';
import type { Tab } from '../../browser/protocol';
import { tabUnits, type DragPoint, type TabDragPreview } from '../../browser/splits';
import './tab-drag.css';

function visualCopy(element: HTMLElement) {
  const copy = element.cloneNode(true) as HTMLElement;
  copy.inert = true;
  copy.setAttribute('aria-hidden', 'true');
  for (const node of [copy, ...copy.querySelectorAll('*')]) {
    for (const attr of ['id', 'data-tab-id', 'role', 'title']) node.removeAttribute(attr);
  }
  return copy;
}

export function tabDragPreview(controller: ShellController) {
  let finishLanding: (() => void) | undefined;
  return (sourceId: string, downX: number, downY: number, incoming?: Tab): TabDragPreview | undefined => {
    finishLanding?.();
    const tabList = document.querySelector<HTMLElement>('.shell .tab-list');
    const vertical = !!tabList?.closest('.vertical');
    if (!vertical && incoming) return; // Native horizontal drags use the Qt image and insertion marker.
    if (!tabList) return;
    const list = tabList;
    const sidebar = list.parentElement!;
    const current = controller.state().browser;
    const browser = incoming && !current.tabs.some(tab => tab.id === sourceId)
      ? { ...current, tabs: [...current.tabs, incoming] } : current;
    const source = browser.tabs.find(tab => tab.id === sourceId)!;
    const originals = new Map(Array.from(list.querySelectorAll<HTMLElement>('[role=tab]'), button =>
      [button.dataset.tabId!, button.closest<HTMLElement>('.tab')!] as const));
    const row = originals.get(sourceId);
    if (!row && !incoming) return;
    const area = list.getBoundingClientRect();
    const scrollY = vertical || !!list.closest('.wrap-tabs');
    const footer = Array.from(list.querySelectorAll<HTMLElement>('.new-tab, .tab-list-overscroll'), visualCopy);
    const layer = document.createElement('div');
    layer.className = 'tab-list drag-projection';
    layer.inert = true;
    layer.setAttribute('aria-hidden', 'true');
    Object.assign(layer.style, { left: area.left+'px', top: area.top+'px', width: area.width+'px', height: area.height+'px' });
    const pins = document.createElement('div');
    pins.className = 'pinned-tabs';
    const pinBasis = list.querySelector<HTMLElement>('.pinned-tabs')?.style.getPropertyValue('--haz-pin-basis');
    if (pinBasis) pins.style.setProperty('--haz-pin-basis', pinBasis);
    const copies = new Map(Array.from(originals, ([id, el]) => [id, visualCopy(el)]));
    const slot = copies.get(sourceId) ?? document.createElement('div');
    slot.classList.add('tab', 'drag-slot');
    copies.set(sourceId, slot);
    layer.style.setProperty('--tab-overscroll', list.style.getPropertyValue('--tab-overscroll'));
    sidebar.append(layer);
    // Qt already draws the dragged tab during a native window-to-window drag.
    const lifted = row && !incoming ? visualCopy(row) : undefined;
    const bounds = row?.getBoundingClientRect();
    if (lifted && bounds) {
      lifted.classList.add('drag-lifted');
      lifted.classList.toggle('drag-pin', !!source.pinned);
      Object.assign(lifted.style, { left: bounds.left+'px', top: bounds.top+'px', width: bounds.width+'px', height: bounds.height+'px' });
      sidebar.append(lifted);
    }
    list.classList.add('drag-original');
    const animate = !matchMedia('(prefers-reduced-motion: reduce)').matches;
    let previous = '', scrollFrame = 0, scrollSpeed = 0;
    let pointer: DragPoint;
    const motions = new Map<HTMLElement, Animation>();
    let expected: readonly Tab[] = [];
    const syncScroll = () => { layer.scrollTop = list.scrollTop; layer.scrollLeft = list.scrollLeft; };
    const draw = (tabId?: string, placement: TabPlacement = 'after') => {
      const key = JSON.stringify([tabId, placement]);
      if (previous === key) return;

      previous = key;
      const old = new Map([...copies].map(([id, el]) => [id, el.getBoundingClientRect()]));
      for (const motion of motions.values()) motion.cancel();
      motions.clear();
      const projected = tabId ? {...browser, ...projectTabMove(browser.tabs, browser.splits ?? [], sourceId, tabId, placement)} : current;
      const parents = new Set(projected.tabs.map(tab => tab.parentId).filter(Boolean));
      layer.replaceChildren();
      pins.replaceChildren();
      const units = tabUnits(projected);
      expected = units.flatMap(unit => unit.tabs);
      for (const unit of units) {
        const pinned = unit.tabs[0]!.pinned;
        const wrap = document.createElement('div');
        wrap.className = 'tab-unit' + (pinned ? ' pinned-tab-unit' : '') + (unit.tabs.length === 2 ? ' split-tab' : '');
        if (pinned && !pins.parentNode) layer.append(pins);
        (pinned ? pins : layer).append(wrap);
        for (const tab of unit.tabs) {
          const copy = copies.get(tab.id)!;
          copy.classList.toggle('tree-child', !!tab.parentId);
          copy.classList.toggle('tree-root', parents.has(tab.id));
          if (tab.parentId || parents.has(tab.id)) copy.dataset.group = tab.parentId ?? tab.id;
          else delete copy.dataset.group;
          copy.toggleAttribute('data-drag-parent', placement === 'inside' && tab.id === projected.tabs.find(t => t.id === sourceId)?.parentId);
          if (tab.parentId && projected.tabs[projected.tabs.indexOf(tab) + 1]?.parentId !== tab.parentId) copy.dataset.groupEnd = 'true';
          else delete copy.dataset.groupEnd;
          wrap.append(copy);
        }
      }
      layer.append(...footer);
      syncScroll();
      if (!animate) return;
      const positions = [...copies].map(([id, el]) => ({el, before: old.get(id)!, after: el.getBoundingClientRect()}));
      for (const {el, before, after} of positions) {
        const dx = before.left-after.left, dy = before.top-after.top;
        if (el === slot || !before.width || (!dx && !dy)) continue;
        motions.set(el, el.animate([{transform: 'translate('+dx+'px,'+dy+'px)'}, {transform: 'none'}],
          {duration: 145, easing: 'cubic-bezier(.2,.7,.2,1)'}));
      }
    };
    draw();
    list.addEventListener('scroll', syncScroll);
    const autoScroll = () => {
      scrollFrame = 0;
      const axis = scrollY ? 'scrollTop' : 'scrollLeft';
      const before = list[axis];
      list[axis] += scrollSpeed;
      if (before !== list[axis]) target(pointer);
    };
    function target(event: DragPoint) {
      pointer = event;
      const x = event.clientX, y = event.clientY;
      if (lifted) lifted.style.transform = 'translate('+(x-downX)+'px,'+(y-downY)+'px)';
      // Only the original, stationary hit boxes participate. Animated neighbours
      // cannot switch the target back underneath a stationary pointer.
      const hit = document.elementFromPoint(x, y);
      const inside = !!hit && sidebar.contains(hit);
      const over = inside && list.contains(hit) ? hit.closest('.tab-unit') : null;
      const hovered = hit?.closest('.tab') ?? over?.querySelector('.tab');
      let tabId = hovered?.querySelector<HTMLElement>('[data-tab-id]')?.dataset.tabId;
      if (!tabId && inside && list.contains(hit) && x >= area.left && x <= area.right) {
        // A flex gap is part of the neighbouring drop zones too.
        let nearest = Infinity;
        for (const [id, original] of originals) {
          const rect = original.getBoundingClientRect();
          const dx = Math.max(rect.left-x, 0, x-rect.right);
          const dy = Math.max(rect.top-y, 0, y-rect.bottom);
          if (dx*dx + dy*dy < nearest) { nearest = dx*dx + dy*dy; tabId = id; }
        }
      }
      let placement: TabPlacement = 'after';
      if (inside && !tabId && (vertical ? y >= area.bottom : x >= area.right) && !source.pinned) {
        tabId = browser.tabs.findLast(tab => !tab.pinned && !tab.parentId && tab.id !== sourceId)?.id;
      } else if (tabId) {
        const targetTab = browser.tabs.find(t => t.id === tabId);
        const rect = originals.get(tabId)?.getBoundingClientRect();
        if (!rect) return { placement };
        const onRow = x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom;
        if (!vertical) {
          placement = onRow ? tabDropPlacement(x - rect.left, rect.width) : x < rect.left ? 'before' : 'after';
        } else {
          const before = incoming
            ? (source.pinned ? x < rect.left + rect.width / 2 : y < rect.top + rect.height / 2)
            : browser.tabs.findIndex(t => t.id === tabId) < browser.tabs.indexOf(source);
          placement = before ? 'before' : 'after';
          const indent = x >= (incoming ? rect.left + rect.width / 2 : downX) + 24;
          if (!source.pinned && onRow && indent && canDropTab(browser.tabs, sourceId, tabId, 'inside')) placement = 'inside';
          else if (!source.parentId && targetTab?.parentId) tabId = targetTab.parentId;
        }
      }
      if (!tabId || !canDropTab(browser.tabs, sourceId, tabId, placement)) tabId = undefined;
      draw(tabId, placement);
      const start = scrollY ? y-area.top : x-area.left;
      const end = scrollY ? area.bottom-y : area.right-x;
      scrollSpeed = inside && start >= 0 && end >= 0
        ? (Math.max(0, 24-end) - Math.max(0, 24-start))/3 : 0;
      if (scrollSpeed && !scrollFrame) scrollFrame = requestAnimationFrame(autoScroll);
      return {tabId, placement};
    }
    return {target, dispose(settle) {
      cancelAnimationFrame(scrollFrame);
      list.removeEventListener('scroll', syncScroll);
      let observer: MutationObserver | undefined;
      let timeout: number | undefined;
      let landing: Animation | undefined;
      const finish = () => {
        observer?.disconnect();
        window.clearTimeout(timeout);
        if (landing) { landing.onfinish = landing.oncancel = null; landing.cancel(); }
        for (const motion of motions.values()) motion.cancel();
        lifted?.remove();
        layer.remove();
        list.classList.remove('drag-original');
        finishLanding = undefined;
      };
      if (!settle || !lifted || !bounds) { finish(); return; }
      if (settle === 'cancel') draw();
      finishLanding = finish;
      // The WebUI response can arrive several paints after pointerup. Keep the
      // projection until both the landing and the real list have caught up.
      const reveal = () => {
        const buttons = list.querySelectorAll<HTMLElement>('[role=tab]');
        if (buttons.length !== expected.length || !expected.every((tab, i) => {
          const button = buttons[i]!;
          const row = button.closest<HTMLElement>('.tab')!;
          return button.dataset.tabId === tab.id && (row.classList.contains('tree-child') ? row.dataset.group : undefined) === tab.parentId;
        })) return;
        finish();
      };
      const landed = () => {
        lifted.remove();
        slot.classList.remove('drag-slot');
        observer = new MutationObserver(reveal);
        observer.observe(list, { childList: true, subtree: true, attributes: true, attributeFilter: ['class','data-group','data-tab-id'] });
        reveal();
      };
      // A rejected command or a concurrent tab close must never leave the rail hidden.
      timeout = window.setTimeout(finish, 1000);
      const from = lifted.getBoundingClientRect();
      const to = slot.getBoundingClientRect();
      if (!animate || Math.hypot(to.x-from.x, to.y-from.y, to.width-from.width, to.height-from.height) < 2) {
        landed();
        return;
      }
      landing = lifted.animate([from, to].map(rect => ({
        transform: 'translate('+(rect.x-bounds.x)+'px,'+(rect.y-bounds.y)+'px)',
        width: rect.width+'px', height: rect.height+'px',
      })), {duration: 145, easing: 'ease-out', fill: 'forwards'});
      landing.onfinish = landed;
      landing.oncancel = finish;
    }};
  };
}
