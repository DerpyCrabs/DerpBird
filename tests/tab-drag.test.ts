import { expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import { createBirdFixture } from '../demos/derpdesign/fixture';
import type { ShellController } from '../src/browser/controller';
import { canDropTab } from '../src/browser/tab-tree';
import { tabDragPreview } from '../src/ui/design/tab-drag';

for (const cancel of [false, true]) test(cancel ? 'Escape animates back to the original slot' : 'landing uses the projected slot until the reordered DOM arrives', async () => {
  const window = new Window();
  const document = window.document;
  const fixture = createBirdFixture('vertical', canDropTab);
  const globals = { window, document, MutationObserver: window.MutationObserver,
    matchMedia: () => ({ matches: false }), cancelAnimationFrame: window.cancelAnimationFrame.bind(window) };
  const previous = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  try {
    Object.assign(globalThis, globals);
    const rows = fixture.snapshot().tabs.map(t =>
      `<div class="tab-unit"><div class="tab"><button role="tab" data-tab-id="${t.id}"></button></div></div>`);
    document.body.innerHTML = `<main class="shell vertical"><aside class="tabs"><div class="tab-list">${rows.join('')}<button class="new-tab"></button></div></aside></main>`;
    const list = document.querySelector('.tab-list')!;
    list.getBoundingClientRect = () => new window.DOMRect(0, 0, 200, 600);
    list.querySelectorAll('.tab').forEach((row, i) => {
      row.getBoundingClientRect = () => new window.DOMRect(0, i * 32, 200, 32);
    });
    document.elementFromPoint = () => list;
    const controller = { state: () => ({ browser: fixture.snapshot() }) } as ShellController;
    const preview = tabDragPreview(controller)('research', 80, 16)!;
    expect(preview.target({ clientX: 120, clientY: 400 })).toEqual({ tabId: 'release', placement: 'after' });
    expect(document.querySelector('.drag-projection .new-tab')).toBeTruthy();
    const slot = document.querySelector('.drag-slot')!;
    slot.getBoundingClientRect = () => new window.DOMRect(0, slot.parentElement!.previousElementSibling ? 64 : 0, 200, 32);
    const lifted = document.querySelector('.drag-lifted')!;
    lifted.getBoundingClientRect = () => new window.DOMRect(40, 384, 200, 32);
    const motion = { onfinish: null as (() => void) | null, cancel() {} };
    let frames: Keyframe[] = [];
    Object.assign(lifted, { animate(values: Keyframe[]) { frames = values; return motion; } });
    preview.dispose(cancel ? 'cancel' : true);
    expect(frames[1]?.transform).toBe(cancel ? 'translate(0px,0px)' : 'translate(0px,64px)');
    motion.onfinish!();
    if (!cancel) {
      expect(list.classList.contains('drag-original')).toBe(true);
      expect(document.querySelector('.drag-projection')).toBeTruthy();
      list.insertBefore(list.firstElementChild!, list.querySelector('.new-tab'));
      await window.happyDOM.waitUntilComplete();
    }
    expect(document.querySelector('.drag-projection, .drag-lifted, .drag-original')).toBeNull();
  } finally {
    for (const [key, value] of previous) {
      if (value) Object.defineProperty(globalThis, key, value);
      else Reflect.deleteProperty(globalThis, key);
    }
    fixture.dispose();
    await window.happyDOM.close();
  }
});
