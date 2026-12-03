import { expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import { observeActiveTab } from '../src/browser/tab-visibility';
import { observeTabOverscroll } from '../src/ui/design/tab-overscroll';

test('reveals selected tabs on either axis without stealing focus or undoing manual scrolling on title updates', async () => {
  const window = new Window();
  const document = window.document;
  document.body.innerHTML = '<main class="shell horizontal"><input><div class="tab-list"><div class="tab"><button role="tab" aria-selected="false">First</button></div><div class="tab"><button role="tab" aria-selected="true">Last</button></div></div></main>';
  const list = document.querySelector('.tab-list')! as unknown as HTMLElement;
  const tabs = Array.from(document.querySelectorAll('.tab'));
  const buttons = Array.from(document.querySelectorAll('button'));
  let vertical = false;
  list.getBoundingClientRect = () => new window.DOMRect(0, 0, 100, 100) as unknown as DOMRect;
  tabs.forEach((tab, i) => {
    tab.getBoundingClientRect = () => new window.DOMRect(vertical ? 0 : i * 200 - list.scrollLeft,
      vertical ? i * 200 - list.scrollTop : 0, 40, 36);
  });
  const input = document.querySelector('input')!; input.focus();
  const stop = observeActiveTab(document as unknown as Document);
  const settle = () => new Promise(resolve => setTimeout(resolve, 30));
  try {
    await settle(); expect(list.scrollLeft).toBe(140); expect(document.activeElement).toBe(input);
    buttons[1]!.setAttribute('aria-selected', 'false'); buttons[0]!.setAttribute('aria-selected', 'true');
    await settle(); expect(list.scrollLeft).toBe(0);
    list.scrollLeft = 10; buttons[0]!.textContent = 'Updated title';
    await settle(); expect(list.scrollLeft).toBe(10);
    vertical = true; document.querySelector('.shell')!.className = 'shell vertical';
    buttons[0]!.setAttribute('aria-selected', 'false'); buttons[1]!.setAttribute('aria-selected', 'true');
    await settle(); expect(list.scrollTop).toBe(136); expect(document.activeElement).toBe(input);
    stop(); buttons[1]!.setAttribute('aria-selected', 'false'); buttons[0]!.setAttribute('aria-selected', 'true');
    await settle(); expect(list.scrollTop).toBe(136);
  } finally { stop(); await window.happyDOM.close(); }
});

test('vertical overscroll activates only on overflow and holds scroll steady while closing tabs', async () => {
  const window = new Window();
  const document = window.document;
  const prevRaf = globalThis.requestAnimationFrame;
  const prevCancel = globalThis.cancelAnimationFrame;
  const prevMutation = globalThis.MutationObserver;
  const prevResize = globalThis.ResizeObserver;
  const prevMatchMedia = globalThis.matchMedia;
  globalThis.requestAnimationFrame = cb => setTimeout(() => cb(performance.now()), 0) as unknown as number;
  globalThis.cancelAnimationFrame = id => clearTimeout(id);
  globalThis.MutationObserver = window.MutationObserver as unknown as typeof MutationObserver;
  globalThis.ResizeObserver = window.ResizeObserver as unknown as typeof ResizeObserver;
  globalThis.matchMedia = (() => ({ matches: true })) as unknown as typeof matchMedia;

  document.body.innerHTML = '<main class="shell vertical"><aside class="tabs"><div class="tab-list"><div class="tab-unit"><div class="tab"><button role="tab">A</button><button class="close-tab">x</button></div></div><div class="tab-unit"><div class="tab"><button role="tab">B</button><button class="close-tab">x</button></div></div><button class="new-tab">New tab</button><div class="tab-list-overscroll"></div></div></aside></main>';
  const shell = document.querySelector('.shell')! as unknown as HTMLElement;
  const tabs = document.querySelector('.tabs')! as unknown as HTMLElement;
  const list = document.querySelector('.tab-list')! as unknown as HTMLElement;
  const overscroll = document.querySelector('.tab-list-overscroll')! as unknown as HTMLElement;

  let contentHeight = 400;
  let viewHeight = 600;
  Object.defineProperty(list, 'clientHeight', { get: () => viewHeight, configurable: true });
  Object.defineProperty(overscroll, 'offsetTop', { get: () => contentHeight, configurable: true });
  Object.defineProperty(overscroll, 'offsetHeight', { get: () => parseInt(list.style.getPropertyValue('--tab-overscroll') || '0', 10), configurable: true });
  Object.defineProperty(list, 'scrollHeight', { get: () => contentHeight + overscroll.offsetHeight, configurable: true });

  const stop = observeTabOverscroll(shell, tabs, list);
  const settle = () => new Promise(resolve => setTimeout(resolve, 25));
  try {
    // No overscroll while tabs + "+ New tab" fit within the viewport.
    expect(list.style.getPropertyValue('--tab-overscroll')).toBe('0px');

    // Once tabs overflow, adaptive overscroll (~32% of viewport) appears below "+ New tab".
    contentHeight = 900;
    list.append(document.createElement('div') as unknown as Node);
    await settle();
    expect(list.style.getPropertyValue('--tab-overscroll')).toBe('192px');

    // Scroll to the bottom of overscroll and close a tab with the pointer inside the rail.
    list.scrollTop = 492; // 900 + 192 - 600
    tabs.dispatchEvent(new window.Event('pointerenter') as unknown as Event);
    const closeBtn = document.querySelector('.close-tab')!;
    closeBtn.dispatchEvent(new window.Event('pointerdown', { bubbles: true }));
    contentHeight = 866; // -34px removed tab
    document.querySelector('.tab-unit')!.remove();
    await settle();

    // Overscroll compensates by +34px so scrollTop stays pinned at 492 without jumping upward.
    expect(list.style.getPropertyValue('--tab-overscroll')).toBe('226px');
    expect(list.scrollTop).toBe(492);

    // Involuntary upward auto-reveal during close guard is suppressed.
    list.dataset.scrollAnimating = 'true';
    list.scrollTop = 100;
    list.dispatchEvent(new window.Event('scroll') as unknown as Event);
    expect(list.scrollTop).toBe(492);
    list.dataset.scrollAnimating = 'false';

    // Leaving the sidebar settles overscroll back to base.
    tabs.dispatchEvent(new window.Event('pointerleave') as unknown as Event);
    await settle();
    expect(list.style.getPropertyValue('--tab-overscroll')).toBe('192px');
  } finally {
    stop();
    globalThis.requestAnimationFrame = prevRaf;
    globalThis.cancelAnimationFrame = prevCancel;
    globalThis.MutationObserver = prevMutation;
    globalThis.ResizeObserver = prevResize;
    globalThis.matchMedia = prevMatchMedia;
    await window.happyDOM.close();
  }
});
