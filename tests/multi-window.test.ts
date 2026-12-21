import { describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import { mount } from 'effectweb';
import { decodeChromeLayout, layoutFromSettings, layoutToSettings, verticalLayout, type ChromeLayout } from '../src/browser/chrome-layout';
import { createController } from '../src/browser/controller';
import { decodeSnapshot, type Command, type NativePort, type WindowInfo } from '../src/browser/protocol';
import { shellView } from '../src/ui/Shell';
import { mountBrowserChrome } from '../src/ui/design/chrome';
import { observeViewport } from '../src/browser/viewport';

const makeTab = (id: string, url = `https://${id}.example/`, title = id) => ({
  id,
  url,
  title,
  private: false,
  loading: false,
  canGoBack: false,
  canGoForward: false,
  pinned: false,
  audible: false,
  muted: false,
});

const sampleWindowInfo: WindowInfo = {
  id: '2',
  name: 'left',
  isPrimary: false,
  hasLayoutOverrides: true,
  canName: true,
  open: [
    { id: '1', name: 'main', title: 'Home', tabCount: 4, isPrimary: true, current: false },
    { id: '2', name: 'left', title: 'Docs', tabCount: 2, isPrimary: false, current: true },
  ],
  closedNamed: [
    { id: '3', name: 'right', title: 'https://video.example/', tabCount: 3, isPrimary: false, hasLayoutOverrides: true },
  ],
  recentlyClosed: [
    { id: '4', title: 'https://temp.example/', tabCount: 1 },
  ],
};

function createFixture(layout: ChromeLayout = { preset: 'sidebar', side: 'left', address: 'top' }, windowInfo: WindowInfo = sampleWindowInfo) {
  let revision = 0;
  let listener: ((value: unknown) => void) | undefined;
  let chromeLayout = layout;
  const commands: Command[] = [];
  const snapshot = () => ({
    version: 1,
    revision: ++revision,
    preferences: { layout: verticalLayout(chromeLayout) ? 'vertical' : 'horizontal', chromeLayout },
    windowInfo,
    scriptCommands: [{ id: 'cmd-1', script: 'Fixture', label: 'Run fixture', title: 'Run fixture', accessKey: 'r', autoClose: true }],
    tabs: [makeTab('a'), makeTab('b')],
    activeTabId: 'a',
  });
  const port: NativePort = {
    version: 1,
    snapshot: async () => snapshot(),
    subscribe: cb => {
      listener = cb;
      return () => { listener = undefined; };
    },
    request: async command => { commands.push(command); },
  };
  return {
    port,
    commands,
    snapshot,
    setFrame(enabled: boolean, next: ChromeLayout) {
      windowInfo = { ...windowInfo, clientFrame: enabled };
      chromeLayout = next;
      listener?.(snapshot());
    },
    setLayout(next: ChromeLayout) {
      chromeLayout = next;
      listener?.(snapshot());
    },
  };
}

const tick = (ms = 5) => new Promise(resolve => setTimeout(resolve, ms));

describe('multi-window layout and protocol', () => {
  test('autoHide round-trips through chrome-layout settings and rejects invalid types', () => {
    const withAutoHide: ChromeLayout = { preset: 'compact', side: 'right', address: 'top', autoHide: true };
    expect(layoutFromSettings(layoutToSettings(withAutoHide))).toEqual(withAutoHide);
    expect(decodeChromeLayout(withAutoHide)).toEqual(withAutoHide);

    const withoutAutoHide: ChromeLayout = { preset: 'sidebar', side: 'left', address: 'bottom' };
    expect(layoutFromSettings(layoutToSettings(withoutAutoHide))).toEqual(withoutAutoHide);
    expect(decodeChromeLayout({ ...withoutAutoHide, autoHide: false })).toEqual(withoutAutoHide);

    expect(() => decodeChromeLayout({ ...withoutAutoHide, autoHide: 'yes' })).toThrow();
  });

  test('decodeSnapshot validates and freezes windowInfo', () => {
    const f = createFixture();
    const decoded = decodeSnapshot(f.snapshot());
    expect(decoded.windowInfo).toEqual(sampleWindowInfo);
    expect(Object.isFrozen(decoded.windowInfo)).toBe(true);
    expect(Object.isFrozen(decoded.windowInfo?.open)).toBe(true);
    expect(() => decodeSnapshot({ ...f.snapshot(), windowInfo: { id: '', open: [], closedNamed: [], recentlyClosed: [] } })).toThrow();
  });

  test('controller dispatches scoped layout overrides, window rename, and reset commands', async () => {
    const f = createFixture();
    const c = createController(f.port);
    await c.ready;

    c.setChromeLayout({ preset: 'compact', side: 'right', address: 'top', autoHide: true }, 'window');
    await tick();
    expect(f.commands.at(-1)).toEqual({
      type: 'shell.set-chrome-layout',
      layout: { preset: 'compact', side: 'right', address: 'top', autoHide: true },
      scope: 'window',
    });

    c.resetWindowLayout();
    await tick();
    expect(f.commands.at(-1)).toEqual({ type: 'shell.reset-window-layout' });

    c.openWindowNameDialog();
    expect(c.state().windowNameDialog?.value).toBe('left');
    c.editWindowName('side-monitor');
    c.saveWindowName();
    await tick();
    expect(f.commands.at(-1)).toEqual({ type: 'window.rename', name: 'side-monitor' });
    expect(c.state().windowNameDialog).toBeNull();

    c.saveWindowName(null);
    await tick();
    expect(f.commands.at(-1)).toEqual({ type: 'window.rename', name: null });

    await c.close();
  });
});

describe('chrome context menu and auto-hide DOM behavior', () => {
  test('right-clicking empty tabbar space opens chrome menu with per-window auto-hide and layout controls', async () => {
    const dom = new Window({ url: 'https://derpbird.test/' });
    const proto = dom.window.HTMLElement.prototype as unknown as Record<string, unknown>;
    if (!proto.showPopover) proto.showPopover = function () {};
    if (!proto.hidePopover) proto.hidePopover = function () {};
    const doc = dom.document as unknown as Document;
    const prev = { window: globalThis.window, document: globalThis.document, Element: globalThis.Element, HTMLElement: globalThis.HTMLElement, Node: globalThis.Node, DOMRect: globalThis.DOMRect, Event: globalThis.Event, CustomEvent: globalThis.CustomEvent, ResizeObserver: globalThis.ResizeObserver, MutationObserver: globalThis.MutationObserver, matchMedia: globalThis.matchMedia, requestAnimationFrame: globalThis.requestAnimationFrame, cancelAnimationFrame: globalThis.cancelAnimationFrame };
    Object.assign(globalThis, {
      window: dom.window,
      document: doc,
      Element: dom.window.Element,
      HTMLElement: dom.window.HTMLElement,
      Node: dom.window.Node,
      DOMRect: dom.window.DOMRect,
      Event: dom.window.Event,
      CustomEvent: dom.window.CustomEvent,
      ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
      MutationObserver: dom.window.MutationObserver,
      matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
      requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0) as unknown as number,
      cancelAnimationFrame: (id: number) => clearTimeout(id),
    });
    const host = doc.createElement('div');
    doc.body.append(host);
    const f = createFixture({ preset: 'sidebar', side: 'left', address: 'top' });
    const controller = createController(f.port);
    const mounted = mount(host, shellView(controller), controller.source);
    await controller.ready;
    await tick();
    const stopChrome = mountBrowserChrome(controller);
    const stopViewport = observeViewport(doc, cmd => controller.send(cmd), () => controller.state().connected);

    try {
      expect(doc.querySelector('.client-frame')).toBeNull();
      f.setFrame(true, { preset: 'compact', side: 'left', address: 'top' });
      await tick();
      expect(doc.querySelector('.client-frame')).toBeNull();
      doc.querySelector<HTMLButtonElement>('button[aria-label="Menu"]')!.click();
      await tick();
      doc.querySelector<HTMLButtonElement>('[role="menuitem"][aria-label="Close window"]')!.click();
      await tick();
      expect(f.commands.filter(c => c.type.startsWith('window.')).at(-1)?.type).toBe('window.close');
      for (const side of ['left', 'right'] as const) {
        f.setFrame(true, { preset: 'sidebar', side, address: 'top' });
        await tick();
        expect(doc.querySelector('.client-frame')).toBeNull();
        const menu = doc.querySelector<HTMLButtonElement>('.navigation [aria-label="Menu"]')!;
        const before = f.commands.filter(c => c.type === 'window.move').length;
        for (const target of [doc.querySelector('#location')!, menu]) {
          target.dispatchEvent(new dom.window.PointerEvent('pointerdown', { bubbles: true, button: 0, buttons: 1 }) as unknown as Event);
          for (const clientX of [2, 8, 15])
            target.dispatchEvent(new dom.window.PointerEvent('pointermove', { bubbles: true, buttons: 1, clientX }) as unknown as Event);
          target.dispatchEvent(new dom.window.PointerEvent('pointerup', { bubbles: true }) as unknown as Event);
        }
        menu.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, detail: 1 }) as unknown as Event);
        await tick();
        expect(f.commands.filter(c => c.type === 'window.move')).toHaveLength(before + 1);
        expect(controller.state().panel).toBeNull();
      }
      for (const preset of ['sidebar', 'classic', 'bottom'] as const) {
        f.setFrame(true, { preset, side: 'left', address: preset === 'classic' ? 'top' : 'bottom' });
        await tick();
        const buttons = Array.from(doc.querySelectorAll<HTMLButtonElement>('.client-frame button'));
        expect(buttons.length).toBe(3);
        for (const button of buttons) button.click();
        await tick();
        expect(f.commands.filter(c => c.type.startsWith('window.')).slice(-3).map(c => c.type))
          .toEqual(['window.minimize', 'window.maximize', 'window.close']);
      }
      f.setFrame(false, { preset: 'sidebar', side: 'left', address: 'top' });
      await tick();
      expect(doc.querySelector('.client-frame')).toBeNull();
      // Right-click empty area of tabbar -> chrome menu opens.
      const tabs = doc.querySelector<HTMLElement>('aside.tabs')!;
      tabs.dispatchEvent(new dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 200 }) as unknown as Event);
      await tick();
      expect(controller.state().chromeMenu).not.toBeNull();
      const autoHideBtn = Array.from(doc.querySelectorAll<HTMLButtonElement>('.chrome-menu [role=menuitem]'))
        .find(btn => btn.textContent?.includes('Auto-hide tab bar'));
      expect(autoHideBtn).toBeDefined();

      autoHideBtn!.click();
      await tick();
      expect(f.commands.filter(c => c.type === 'shell.set-chrome-layout').at(-1)).toEqual({
        type: 'shell.set-chrome-layout',
        layout: { preset: 'sidebar', side: 'left', address: 'top', autoHide: true },
        scope: 'window',
      });

      // Enable autoHide via native snapshot -> edge triggers render, chrome starts hidden.
      f.setLayout({ preset: 'sidebar', side: 'left', address: 'top', autoHide: true });
      await tick();
      const shell = doc.querySelector<HTMLElement>('.shell')!;
      expect(shell.classList.contains('auto-hide-chrome')).toBe(true);
      expect(shell.classList.contains('chrome-revealed')).toBe(false);
      const leftTrigger = doc.querySelector<HTMLElement>('.chrome-edge-trigger.edge-left');
      const topTrigger = doc.querySelector<HTMLElement>('.chrome-edge-trigger.edge-top');
      expect(leftTrigger).not.toBeNull();
      expect(topTrigger).toBeNull();

      // Brief hover across edge (<110ms, simulating monitor boundary sweep) does NOT flash chrome.
      leftTrigger!.dispatchEvent(new dom.window.PointerEvent('pointermove', { bubbles: true }) as unknown as Event);
      await tick(40);
      doc.getElementById('content-surface')!.dispatchEvent(new dom.window.PointerEvent('pointermove', { bubbles: true }) as unknown as Event);
      await tick(100);
      expect(controller.state().chromeRevealed).toBe(false);

      // Sustained hover on edge (>110ms) reveals chrome.
      leftTrigger!.dispatchEvent(new dom.window.PointerEvent('pointermove', { bubbles: true }) as unknown as Event);
      await tick(140);
      expect(controller.state().chromeRevealed).toBe(true);
      expect(shell.classList.contains('chrome-revealed')).toBe(true);

      // Clicking/deactivating shell starts the hide transition (keeping data-chrome-animating briefly) and clears it after.
      dom.window.dispatchEvent(new dom.window.Event('derpbird-shell-deactivate'));
      await tick();
      expect(controller.state().chromeRevealed).toBe(false);
      expect(shell.dataset.chromeAnimating).toBe('true');
      await tick(240);
      expect(shell.dataset.chromeAnimating).toBeUndefined();

      // External tab drag immediately reveals auto-hidden chrome.
      dom.window.dispatchEvent(new dom.window.CustomEvent('derpbird-external-tab-drag', { detail: { active: true } }));
      await tick();
      expect(controller.state().chromeRevealed).toBe(true);

      // Browser menu renders Windows and Script commands as cascading flyout submenus (not inline details).
      controller.setPanel('menu');
      await tick();
      const browserMenu = doc.querySelector<HTMLElement>('.browser-menu')!;
      expect(browserMenu).not.toBeNull();
      expect(browserMenu.querySelector('details')).toBeNull();
      const triggers = Array.from(browserMenu.querySelectorAll<HTMLButtonElement>('.shell-submenu-trigger'));
      const windowsTrigger = triggers.find(btn => btn.textContent?.includes('Windows'))!;
      const scriptsTrigger = triggers.find(btn => btn.textContent?.includes('Script commands'))!;
      expect(windowsTrigger).toBeDefined();
      expect(scriptsTrigger).toBeDefined();
      expect(windowsTrigger.getAttribute('aria-expanded')).toBe('false');

      // Opening Windows flyout expands it without expanding Script commands.
      windowsTrigger.click();
      await tick();
      expect(windowsTrigger.getAttribute('aria-expanded')).toBe('true');
      expect(scriptsTrigger.getAttribute('aria-expanded')).toBe('false');
      const windowsPopup = doc.getElementById(windowsTrigger.getAttribute('aria-controls')!)!;
      expect(windowsPopup.classList.contains('shell-submenu')).toBe(true);

      // Opening Script commands closes Windows so only one cascading flyout is open at a time.
      scriptsTrigger.click();
      await tick();
      expect(scriptsTrigger.getAttribute('aria-expanded')).toBe('true');
      expect(windowsTrigger.getAttribute('aria-expanded')).toBe('false');

      // ArrowLeft closes the active submenu without closing the parent menu.
      const scriptsPopup = doc.getElementById(scriptsTrigger.getAttribute('aria-controls')!)!;
      scriptsPopup.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }) as unknown as Event);
      await tick();
      expect(scriptsTrigger.getAttribute('aria-expanded')).toBe('false');
      expect(controller.state().panel).toBe('menu');

      // Reopen Windows flyout and click saved "right" window -> sends window.reopen and closes menu.
      windowsTrigger.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }) as unknown as Event);
      await tick();
      expect(windowsTrigger.getAttribute('aria-expanded')).toBe('true');
      const rightBtn = Array.from(windowsPopup.querySelectorAll<HTMLButtonElement>('[role=menuitem]'))
        .find(btn => btn.textContent?.includes('right'))!;
      expect(rightBtn).toBeDefined();
      rightBtn.click();
      await tick();
      expect(f.commands.at(-1)).toEqual({ type: 'window.reopen', windowId: '3' });
      expect(controller.state().panel).toBeNull();
    } finally {
      stopViewport();
      stopChrome();
      mounted.dispose();
      await controller.close();
      Object.assign(globalThis, prev);
      await dom.happyDOM.close();
    }
  });
});
