import { Window } from 'happy-dom';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { strict as assert } from 'node:assert';
import {decodeProxySnapshot, domainRulesKey, type ProxySnapshot} from '../src/browser/proxy-protocol';
import type { Command } from '../src/browser/protocol';

const window = new Window({ url: 'http://127.0.0.1/', settings: { disableCSSFileLoading: true } });
for (const key of ['window', 'document', 'location', 'HTMLElement', 'HTMLInputElement', 'HTMLDialogElement', 'DOMRect', 'PointerEvent', 'MouseEvent', 'KeyboardEvent', 'ResizeObserver', 'getComputedStyle', 'Element', 'Node', 'Text', 'Comment', 'Event', 'CustomEvent', 'MutationObserver', 'DocumentFragment', 'CSSStyleDeclaration', 'SVGElement']) {
  Object.defineProperty(globalThis, key, { configurable: true, value: key === 'window' ? window : key === 'getComputedStyle' ? window.getComputedStyle.bind(window) : (window as unknown as Record<string, unknown>)[key] });
}
for (const key of ['requestAnimationFrame', 'cancelAnimationFrame', 'matchMedia'] as const)
  Object.defineProperty(globalThis, key, { configurable: true, value: window[key].bind(window) });
// happy-dom lacks the Popover API; real top-layer and focus behavior is covered
// by TestDerpBirdShell and the Wayland input test.
const shownPopovers = new WeakSet<Element>();
const nativeMatches = window.Element.prototype.matches;
window.Element.prototype.matches = function(selector: string) {
  return selector === ':popover-open' ? shownPopovers.has(this as unknown as Element) : nativeMatches.call(this, selector);
};
Object.assign(window.HTMLElement.prototype, {
  showPopover() { shownPopovers.add(this as unknown as Element); },
  hidePopover() { shownPopovers.delete(this as unknown as Element); },
  getAnimations() { return []; },
});
const commands: Command[] = [];
const snapshotListeners = new Set<(snapshot: unknown) => void>();
const notify = (snapshot: unknown) => { for (const listener of snapshotListeners) listener(snapshot); };
let unsubscribed = false;
const autofillActions: unknown[] = [];
let importCalls = 0, passwordImports = 0, importDismissed = 0;
let credentialCopies = 0;
let credentialFills = 0;
let exceptionOrigins: string[] = [];
let captureReads = 0;
let captureSaves = 0;
let captureCancels = 0;
const tab = (id: string) => ({ id, url: `https://${id}.example/`, title: `Site ${id}`, attention: true, loading: false, canGoBack: true, canGoForward: false, pinned: false, private: false, audible: false, muted: false });
let preferences = { layout: 'vertical', compact: false, sidebarWidth: 196, wrapTabs: false };
let revision = 0;
const scriptCommands=[{id:'menu1',script:'Example script',label:'Fixture action',title:'Tooltip',accessKey:'r',autoClose:false}];
const state = () => ({ scriptCommands, version: 1, revision: ++revision, preferences, tabs: [tab('a'), tab('b')], activeTabId: 'a' });
let proxyState:ProxySnapshot={revision:1,active:'direct',options:{schemaVersion:2,'+Proxy':{name:'Proxy',profileType:'FixedProfile',fallbackProxy:{scheme:'http',host:'127.0.0.1',port:1080}},[domainRulesKey]:{'a.example':'Proxy'}}};
let rejectProxyWrite=false, rejectProxySite=false;
const proxyRoute=(host:string)=>(proxyState.options[domainRulesKey] as Record<string,string> | undefined)?.[host]??proxyState.active;
Object.assign(window, { derpbird: {
  proxy: {
    get:async()=>structuredClone(proxyState),
    replace:async(next:ProxySnapshot,url?:string)=>{assert.equal(url,'https://a.example/');if(rejectProxyWrite)throw Error('Proxy settings changed in another window');assert.equal(next.revision,proxyState.revision);proxyState={...decodeProxySnapshot(structuredClone(next)),revision:next.revision+1};return structuredClone(proxyState)},
    site:async(url:string)=>{if(rejectProxySite)throw Error('Page changed');return ({url,host:'a.example',profile:proxyRoute('a.example'),proxied:proxyRoute('a.example')!=='direct',failures:[{host:'cdn.example',count:2,error:'Unable to connect',profile:proxyRoute('cdn.example'),proxied:proxyRoute('cdn.example')!=='direct'}]})},
  },
  version: 1,
  autofill: async (token: string, id?: string) => { autofillActions.push({ token, id }); },
  importer: {
    status: async () => ({ welcome: false, profiles: [{ id: '/fixture/Default', name: 'Chrome · Test' }] }),
    dismiss: async () => { importDismissed++; },
    chrome: async (selection: unknown) => { assert.deepEqual(selection, { profile: '/fixture/Default', bookmarks: true, history: true, tabs: false }); importCalls++; return { bookmarks: 3, history: 4, tabs: 0, skipped: 2, warnings: [] }; },
    passwords: async () => { passwordImports++; return { passwords: 2, skipped: 1, failed: 0 }; },
  },
  credentials: {
    exceptions: {
      list: async () => exceptionOrigins,
      never: async () => { exceptionOrigins = ['https://example.com']; return exceptionOrigins; },
      allow: async () => { exceptionOrigins = []; return exceptionOrigins; },
    },
    capture: {
      read: async () => { captureReads++; return { token: '00000000-0000-4000-8000-000000000001', origin: 'https://example.com', username: 'test' }; },
      save: async (_token: string, target: unknown) => { assert(target); captureSaves++; return { id: 'fixture', origin: 'https://example.com', username: 'test', revision: '2' }; },
      cancel: async () => { captureCancels++; },
    },
    fill: async (entry: unknown) => {
      assert.deepEqual(entry, { id: 'fixture', origin: 'https://example.com', username: 'test', revision: '1' });
      credentialFills++;
    },
    copy: async (entry: unknown) => {
      assert.deepEqual(entry, { id: 'fixture', origin: 'https://example.com', username: 'test', revision: '1' });
      credentialCopies++;
    },
    list: async () => [{ id: 'fixture', origin: 'https://example.com', username: 'test', revision: '1' }],
    reveal: async () => 'fixture-only',
    save: async () => { throw new Error('Unexpected write in dialog keyboard test'); },
    remove: async () => { throw new Error('Unexpected removal in dialog keyboard test'); },
  },
  pageSources: {
    page: async () => ({ tabId: 'a', url: 'https://a.example/', styleRevision: 0, scriptRevision: 0, styles: [], scripts: [] }),
    toggle: async () => { throw new Error('Unexpected source toggle'); },
  },
  styles: {
    list: async () => ({ revision: 0, items: [] }),
    replace: async (value: { revision: number; items: unknown[] }) => ({ ...value, revision: value.revision + 1 }),
  },
  request: async (command: Command) => { commands.push(command);
    if (command.type === 'shell.set-layout') { preferences = { ...preferences, layout: command.layout }; notify?.(state()); }
    if (command.type === 'shell.set-sidebar-width') { preferences = { ...preferences, sidebarWidth: command.width }; notify?.(state()); }
    if (command.type === 'shell.set-wrap-tabs') { preferences = { ...preferences, wrapTabs: command.value }; notify?.(state()); }
  },
  snapshot: async () => state(),
  subscribe: (listener: (snapshot: unknown) => void) => { snapshotListeners.add(listener); return () => { snapshotListeners.delete(listener); unsubscribed = true; }; },
} });
window.document.body.innerHTML = '<div id="app"></div>';
const html = await readFile('dist/index.html', 'utf8');
const entry = html.match(/src="([^"]+\.js)"/)?.[1];
assert(entry, 'built JS entry missing');
const stylesheet = html.match(/href="([^"]+\.css)"/)?.[1];
assert(stylesheet, 'built stylesheet missing');
const style = window.document.createElement('style');
style.textContent = await readFile(resolve('dist', stylesheet), 'utf8');
window.document.head.append(style);
// Vite waits for lazy-chunk stylesheets before importing the shell/managers.
// Load those files locally and deliver the browser load event in this DOM harness.
const lazyStyles = new window.MutationObserver(records => {
  for (const record of records) for (const node of record.addedNodes) {
    if (!(node instanceof window.HTMLLinkElement) || node.rel !== 'stylesheet') continue;
    void (async () => {
      const path = new URL(node.href).pathname;
      const css = window.document.createElement('style');
      css.textContent = await readFile(resolve('dist/assets', path.split('/').pop()!), 'utf8');
      window.document.head.append(css);
      node.dispatchEvent(new window.Event('load'));
    })();
  }
});
lazyStyles.observe(window.document.head, { childList: true });
await import(resolve('dist', entry));
const lastCommand = () => commands.filter(command => command.type !== 'shell.viewport').at(-1);
const settle = () => new Promise(resolve => setTimeout(resolve, 15));
// The entry point lazily imports the shell. Wait for actual mount rather than
// assuming an import and one short timer also completed its dynamic imports.
for (let i = 0; i < 200 && !window.document.querySelector('.tab-title'); i++) await settle();
assert(window.document.querySelector('.tab-title'), 'shell did not mount');
const document = window.document;
const button = (label: string) => {
  const node = document.querySelector(`[aria-label="${label}"]`);
  assert(node, `missing control ${label}`);
  return node as unknown as HTMLElement;
};
const toggleLayout = async () => {
  // Layout now comes from the settings page/native snapshot, not a menu toggle.
  preferences = { ...preferences, layout: preferences.layout === 'vertical' ? 'horizontal' : 'vertical' };
  notify?.(state()); await settle();
};
preferences = { ...preferences, compact: true }; notify?.(state()); await settle();
assert(!document.querySelector('.shell.compact'), 'legacy compact preference is ignored');
assert(!document.querySelector('[aria-label="Toggle tab bar"]'));
assert(document.querySelector('.tab-title'));
assert.equal(window.getComputedStyle(document.querySelector('.tab > button:first-child')!).fontSize, '13px');
assert.equal(window.getComputedStyle(document.querySelector('.new-tab')!).fontSize, '13px');
assert(!document.querySelector('.needs-attention'), 'background title changes must not add attention decoration');
for (const title of document.querySelectorAll('.tab-title')) assert(!window.getComputedStyle(title).textDecoration.includes('underline'), 'tab titles must not be underlined');
document.getElementById('sidebar-resize')!.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true })); await settle();
assert.deepEqual(lastCommand(), { type: 'shell.set-sidebar-width', width: 120 });
assert.equal((document.querySelector('.shell') as unknown as HTMLElement).style.getPropertyValue('--sidebar-width'), '120px');
document.getElementById('sidebar-resize')!.dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true })); await settle();
assert.deepEqual(lastCommand(), { type: 'shell.set-sidebar-width', width: 196 });
assert.equal(document.querySelectorAll('[role=tab]').length, 2);
const original = document.querySelector('[role=tab]');
await toggleLayout();
assert(document.querySelector('.shell.horizontal'));
preferences = { ...preferences, wrapTabs: true }; notify?.(state()); await settle();
assert(document.querySelector('.shell.wrap-tabs'));
preferences = { ...preferences, wrapTabs: false }; notify?.(state()); await settle();
assert(!document.querySelector('.shell.wrap-tabs'));

assert.equal(document.querySelector('[role=tab]'), original, 'layout changes must retain tab DOM');
notify?.(state()); await settle();
assert.equal(document.querySelector('[role=tab]'), original, 'snapshots must retain tab DOM');
const tabKey = async (id: string, key: string) => {
  const target = document.querySelector(`[data-tab-id="${id}"]`)!;
  target.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  await settle();
};
assert.equal(document.querySelector('[data-tab-id="a"]')?.getAttribute('tabindex'), '0');
assert.equal(document.querySelector('[data-tab-id="b"]')?.getAttribute('tabindex'), '-1');
await tabKey('a', 'ArrowRight');
assert.deepEqual(lastCommand(), { type: 'tab.activate', tabId: 'b', focus: 'tab' });
assert.equal((document.activeElement as unknown as HTMLElement)?.dataset.tabId, 'b');
assert.equal(document.querySelector('[data-tab-id="a"]')?.getAttribute('aria-selected'), 'true', 'keyboard activation awaits native state');
await tabKey('b', 'ArrowRight');
assert.deepEqual(lastCommand(), { type: 'tab.activate', tabId: 'a', focus: 'tab' });
await tabKey('a', 'End');
assert.deepEqual(lastCommand(), { type: 'tab.activate', tabId: 'b', focus: 'tab' });
await tabKey('b', 'Home');
assert.deepEqual(lastCommand(), { type: 'tab.activate', tabId: 'a', focus: 'tab' });
await toggleLayout();
assert(document.querySelector('.shell.vertical'));
await tabKey('a', 'ArrowDown');
assert.deepEqual(lastCommand(), { type: 'tab.activate', tabId: 'b', focus: 'tab' });
await tabKey('a', 'ArrowUp');
assert.deepEqual(lastCommand(), { type: 'tab.activate', tabId: 'b', focus: 'tab' });
const beforeIrrelevantArrow = commands.filter(command => command.type === 'tab.activate').length;
await tabKey('a', 'ArrowRight');
assert.equal(commands.filter(command => command.type === 'tab.activate').length, beforeIrrelevantArrow, 'vertical tabs leave horizontal arrows alone');
await toggleLayout();
notify?.({ ...state(), tabs: [tab('a'), { ...tab('b'), attention: true }] });
assert.equal(document.querySelector('[data-tab-id="b"]')?.closest('.tab')?.classList.contains('needs-attention'), false);
notify?.({ ...state(), tabs: [tab('a'), { ...tab('b'), attention: false }] });
assert.equal(document.querySelector('[data-tab-id="b"]')?.closest('.tab')?.classList.contains('needs-attention'), false);
const address = document.querySelector('#location') as unknown as HTMLInputElement;
address.focus();
address.value = 'unfinished.example/path';
address.setSelectionRange(3, 8);
notify?.({ ...state(), tabs: [{ ...tab('a'), title: 'Updated title' }, { ...tab('b'), loading: true }] });
await settle();
assert.equal(document.querySelector('#location'), address, 'background events retain the address input');
assert.equal(address.value, 'unfinished.example/path', 'background events retain an unfinished address');
assert.equal(document.activeElement, address);
assert.equal(address.selectionStart, 3);
assert.equal(address.selectionEnd, 8);
// A new query retains the existing list until its replacement arrives.
address.value = 'e';
address.dispatchEvent(new window.Event('input', { bubbles: true }) as unknown as Event);
await settle();
const firstQuery = commands.findLast(command => command.type === 'browser.suggest');
assert(firstQuery?.type === 'browser.suggest');
const suggestionItems = [{ text: 'https://example.com/', title: 'Example Domain' }];
notify?.({ ...state(), addressSuggestions: { query: firstQuery.query, items: suggestionItems } });
await settle();
const popup = document.querySelector('#address-suggestions');
assert(popup, 'first suggestions appear');
assert.equal(window.getComputedStyle(popup.querySelector('button')!).width, '100%', 'suggestion rows fill the popup instead of inheriting the toolbar icon width');
address.value = 'ex';
address.dispatchEvent(new window.Event('input', { bubbles: true }) as unknown as Event);
await settle();
assert.equal(document.querySelector('#address-suggestions'), popup, 'typing retains popup while the next query is pending');
address.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }) as unknown as Event);
await settle();
assert.equal(popup.querySelector('[aria-selected=true] strong')?.textContent, 'Example Domain', 'visible results remain keyboard selectable');
assert.equal(popup.querySelector('[aria-selected=true] small')?.textContent, 'example.com');
address.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }) as unknown as Event);
await settle();
assert.equal(document.querySelector('#address-suggestions'), null, 'Escape closes retained suggestions');
address.focus(); address.value = 'unfinished draft';
address.dispatchEvent(new window.Event('input', { bubbles: true }) as unknown as Event); await settle();
assert.equal(document.querySelector('#address-suggestions'), null, 'a new edit does not reopen old results');
await settle();
const resumedQuery = commands.findLast(command => command.type === 'browser.suggest');
assert(resumedQuery?.type === 'browser.suggest');
notify?.({ ...state(), addressSuggestions: { query: resumedQuery.query, items: suggestionItems } });
await settle();
assert(document.querySelector('#address-suggestions'));
window.dispatchEvent(new window.Event('blur')); await settle();
assert.notEqual(document.activeElement, address, 'leaving the shell clears the address focus');
assert.equal(document.querySelector('#address-suggestions'), null, 'leaving the shell closes suggestions');
assert.equal(address.value, 'unfinished draft', 'switching away preserves the edit');

address.value = 'example.org:8080/docs';
address.form!.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }) as unknown as Event);
await settle();
assert.deepEqual(lastCommand(), { type: 'tab.navigate-input', tabId: 'a', url: 'example.org:8080/docs' });
button('Back').click(); await settle();
assert.deepEqual(lastCommand(), { type: 'tab.back', tabId: 'a' });
assert.equal((button('Forward') as HTMLButtonElement).disabled, true);
button('Menu').click(); await settle();
assert(document.querySelector('.browser-menu'));
const commandButton=Array.from(document.querySelectorAll('.script-command-menu button')).find(button=>button.textContent?.includes('Fixture action')) as HTMLButtonElement;
assert(commandButton);
commandButton.dispatchEvent(new window.MouseEvent('click',{bubbles:true,shiftKey:true}));await settle();
assert.equal(lastCommand()?.type,'script.command');
assert.equal(document.querySelector('.browser-menu')!==null,true,'autoClose=false keeps menu open');
document.querySelector('.browser-menu')!.dispatchEvent(new window.KeyboardEvent('keydown',{key:'r',bubbles:true,cancelable:true}));await settle();
assert.deepEqual(lastCommand(),{type:'script.command',tabId:'a',id:'menu1',event:{keyboard:true,key:'r',ctrlKey:false,altKey:false,shiftKey:false,metaKey:false}});

(document.activeElement ?? document).dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await settle();
assert.equal(document.querySelector('.browser-menu'), null);
(document.activeElement ?? document).dispatchEvent(new window.KeyboardEvent('keydown', { key: 't', ctrlKey: true, bubbles: true, cancelable: true })); await settle();
assert.deepEqual(lastCommand(), { type: 'tab.create', private: false });
for (const isPrivate of [false, true]) {
  (document.activeElement ?? document).dispatchEvent(new window.KeyboardEvent('keydown', { key: 'n', ctrlKey: true, shiftKey: isPrivate, bubbles: true, cancelable: true })); await settle();
  assert.deepEqual(lastCommand(), { type: 'window.new', private: isPrivate });
  button('Menu').click(); await settle();
  button(isPrivate ? 'Private window' : 'New window').click(); await settle();
  assert.deepEqual(lastCommand(), { type: 'window.new', private: isPrivate });
  assert.equal(document.querySelector('.browser-menu'), null);
}
for (const [label, page] of [['History', 'history'], ['Downloads', 'downloads'], ['Bookmarks', 'bookmarks'], ['Settings', 'settings']]) {
  button('Menu').click(); await settle(); (document.querySelector('.browser-menu [aria-label="' + label + '"]') as HTMLButtonElement).click(); await settle();
  assert.deepEqual(lastCommand(), { type: 'browser.open-page', page });
  assert.equal(document.querySelector('.browser-menu'), null);
}
(document.activeElement ?? document).dispatchEvent(new window.KeyboardEvent('keydown', { key: 'h', ctrlKey: true, bubbles: true, cancelable: true })); await settle();
assert.deepEqual(lastCommand(), { type: 'browser.open-page', page: 'history' });
const reloadKey = new window.KeyboardEvent('keydown', { key: 'r', ctrlKey: true, bubbles: true, cancelable: true });
document.getElementById('location')!.dispatchEvent(reloadKey); await settle();
assert.equal(reloadKey.defaultPrevented, true);
assert.deepEqual(lastCommand(), { type: 'tab.reload', tabId: state().activeTabId });
const context = async () => {
  document.querySelectorAll('[role=tab]')[1]!.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true, button: 2 }));
  document.querySelectorAll('[role=tab]')[1]!.dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 100, clientY: 150 }));
  await new Promise(resolve => setTimeout(resolve, 30));
};
const menuItem = (text: string) => {
  const item = Array.from(document.querySelectorAll('.tab-menu button')).find(button => button.textContent === text);
  assert(item, `missing tab action ${text}`); return item as unknown as HTMLButtonElement;
};
await context();
assert.equal(document.activeElement, document.querySelector('.tab-menu'), 'opening with the pointer does not highlight the first action');
document.activeElement!.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
assert.equal(document.activeElement?.textContent, 'Close tab', 'ArrowUp enters the menu at the last action');
window.dispatchEvent(new window.Event('blur')); await settle();
assert.equal(document.querySelector('.tab-menu'), null, 'moving focus to the native page closes the tab menu');
button('Menu').dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true }));
button('Menu').click(); await settle();
window.dispatchEvent(new window.Event('blur')); await settle();
assert.equal(document.querySelector('.browser-menu'), null, 'moving focus to the native page closes the browser menu');
await context();
document.activeElement!.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
assert.equal(document.activeElement?.textContent, 'Duplicate tab');
menuItem('Pin tab').click(); await settle();
assert.deepEqual(lastCommand(), { type: 'tab.pin', tabId: 'b', value: true });
assert.equal(document.querySelector('.tab-menu'), null);
await context(); menuItem('Mute').click(); await settle();
assert.deepEqual(lastCommand(), { type: 'tab.mute', tabId: 'b', value: true });
await context(); menuItem('Move left').click(); await settle();
assert.deepEqual(lastCommand(), { type: 'tab.move', tabId: 'b', index: 0 });
notify?.({ ...state(), tabs: [{ ...tab('a'), pinned: true }, tab('b')] }); await settle();
assert.equal(document.querySelector('[aria-label="Close Site a"]'), null);
await context(); assert.equal(menuItem('Move left').disabled, true);
(document.activeElement ?? document).dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await settle();
assert.equal(document.querySelector('.tab-menu'), null);
await new Promise(resolve => setTimeout(resolve, 30));
assert.equal((document.activeElement as unknown as HTMLElement)?.dataset.tabId, 'b');
// Group actions retain keyed tabs and forward explicit native operations.
notify?.({ ...state(), tabs: [tab('a'), { ...tab('b'), parentId: 'a' }, tab('c')] }); await settle();
assert.equal(document.querySelector('[data-tab-id="b"]')?.closest('.tab')?.getAttribute('data-group'), 'a');
assert.equal(document.querySelectorAll('.tree-root').length, 1);
assert.equal(document.querySelectorAll('.group-count').length, 0, 'groups do not render counters in either layout');
const rootMenu = async () => {
  document.querySelector('[data-tab-id="a"]')!.dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 100, clientY: 150 }));
  await new Promise(resolve => setTimeout(resolve, 30));
};
await rootMenu(); menuItem('Close tab · keep children').click(); await settle();
assert.deepEqual(lastCommand(), { type: 'tab.close', tabId: 'a' });
await rootMenu(); menuItem('Close entire group (2)').click(); await settle();
assert.deepEqual(lastCommand(), { type: 'tab.close-group', tabId: 'a' });
await rootMenu();
assert(!document.querySelector('.move-to-group'));
assert(!document.querySelector('.tab-menu')!.textContent!.includes('New tab in group'));
document.activeElement!.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await settle();
await context(); menuItem('Move out of group').click(); await settle();
assert.deepEqual(lastCommand(), { type: 'tab.ungroup', tabId: 'b' });
notify?.(state()); await settle();
assert.equal(document.querySelectorAll('.tree-child').length, 0, 'removing parentId must update retained tab objects');
notify?.({ ...state(), splits: [{ id: 'ab', firstTabId: 'a', secondTabId: 'b', axis: 'horizontal', ratio: .5 }] }); await settle();
assert.equal(document.querySelectorAll('.tab-unit').length, 1);
assert.equal(document.querySelectorAll('.split-tab [role=tab]').length, 2);
assert.equal(document.querySelectorAll('.split-tab .close-tab').length, 2);
assert.equal(document.querySelectorAll('.split-tab .tab.active').length, 2, 'both halves share the active tab background');
assert.equal(document.querySelectorAll('.split-tab [aria-selected=true]').length, 1, 'page selection remains independent of the pair highlight');
assert.equal(document.querySelector('.split-divider')?.getAttribute('aria-orientation'), 'vertical');
for (const close of document.querySelectorAll('.close-tab')) {
  assert.equal(window.getComputedStyle(close).marginRight, '8px');
  assert.equal(Number(window.getComputedStyle(close).opacity), .7);
}
await context();
assert(!document.querySelector('.tab-menu')!.textContent!.includes('Create group'));
assert(!document.querySelector('.tab-menu hr + hr'));
menuItem('Switch to top and bottom').click(); await settle();
assert.deepEqual(lastCommand(), { type: 'split.switch', tabId: 'b' });
notify?.(state()); await settle();
assert.equal(document.querySelectorAll('.tab-unit').length, 2);
assert.equal(document.querySelector('.split-divider'), null);
button('Menu').click(); await settle();
button('Styles on this page').click(); await settle();
const manageStyles = Array.from(document.querySelectorAll('.page-sources-popup button')).find(node => node.textContent === 'Manage styles') as unknown as HTMLButtonElement;
assert(manageStyles && !manageStyles.disabled); manageStyles.click(); await settle();
assert(document.querySelector('dialog.tool-library[open]'), 'style manager must open');
const styleButton = (label: string) => {
  const node = Array.from(document.querySelectorAll('.style-manager button, dialog.tool-library button')).find(node => node.textContent === label && !node.closest('[hidden]'));
  assert(node, 'missing style action ' + label);
  return node as unknown as HTMLButtonElement;
};
styleButton('New style').click(); await settle();
const cssInput = document.querySelector('.tool-library textarea[name=source]') as unknown as HTMLTextAreaElement;
assert(cssInput, 'style editor textarea missing');
cssInput.value = '@-moz-document domain("example.com") { body { color: red } }';
cssInput.dispatchEvent(new window.Event('input', { bubbles: true })); await settle();
(document.querySelector('.tool-close') as unknown as HTMLButtonElement).click(); await settle();
assert(document.querySelector('dialog.tool-library[open]'), 'close must preserve a dirty draft');
assert(document.querySelector('.leave-confirm[open]')?.textContent?.includes('Discard unsaved changes'));
styleButton('Keep editing').click(); await settle();
styleButton('Save').click();
for (let attempt = 0; attempt < 100; attempt++) {
  await settle();
  if ((document.querySelector('[data-do=discard]') as HTMLButtonElement).disabled && !cssInput.disabled) break;
}
assert((document.querySelector('[data-do=discard]') as HTMLButtonElement).disabled, 'successful save must clear dirty state');
assert(document.querySelector('.tool-items')?.textContent?.includes('New style'));
styleButton('Delete…').click(); await settle();
assert(document.querySelector('.tool-remove:not([hidden])'));
styleButton('Keep item').click(); await settle();
assert(cssInput.isConnected, 'cancelling deletion must retain the editor');
styleButton('Delete…').click(); await settle();
styleButton('Delete permanently').click(); await settle();
assert.equal(document.querySelector('.tool-library')?.getAttribute('data-screen'), 'library', 'deleted style must leave the editor');
(document.querySelector('.tool-close') as unknown as HTMLButtonElement).click(); await settle();
assert.equal(document.querySelector('dialog.tool-library[open]'), null);
button('Menu').click(); await settle(); button('Passwords').click(); await settle();
assert(document.querySelector('dialog.password-library[open][data-screen=library]'));
(document.querySelector('.password-library .tool-edit') as HTMLButtonElement).click(); await settle();
styleButton('Show').click(); await settle();
assert.equal((document.querySelector('input[name=password][type=text]') as unknown as HTMLInputElement).value, 'fixture-only');
// The focused control can disappear during rendering; document-level Escape
// still hides the secret instead of depending on a dialog descendant target.
(document.activeElement ?? document).dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); await settle();
assert.equal(document.querySelector('input[name=password][type=text]'), null);
assert(document.querySelector('dialog.password-library[open]'));
styleButton('Copy').click(); await settle();
assert.equal(credentialCopies, 1);
assert(document.querySelector('[role=status]')?.textContent?.includes('Password copied'));
assert.equal(document.querySelector('input[name=password][type=text]'), null);
styleButton('Fill login').click(); await settle();
assert.equal(credentialFills, 1);
assert(document.querySelector('[role=status]')?.textContent?.includes('Login filled'));
assert.equal(document.querySelector('input[name=password][type=text]'), null);
styleButton('Generate').click(); await settle();
assert.match((document.querySelector('input[name=password]') as unknown as HTMLInputElement).value, /^[A-Za-z0-9_-]{24}$/);
(document.activeElement ?? document).dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); await settle();
assert(document.querySelector('dialog.password-library[open]'), 'dirty generated draft must not be discarded by Escape');
styleButton('Discard changes').click(); await settle();
assert.equal((document.querySelector('input[name=password]') as unknown as HTMLInputElement).value, '');
styleButton('Add password').click(); await settle();
styleButton('Save from tab').click(); await settle();
assert(document.querySelector('[data-view=capture]:not([hidden])'));
assert(document.querySelector('input[name=password]')?.closest('[hidden]'));
assert.equal(captureSaves, 0);
styleButton('Don’t save').click(); await settle(); assert.equal(captureCancels, 1);
styleButton('Add password').click(); await settle();
styleButton('Save from tab').click(); await settle();
styleButton('Update password for test').click(); await settle();
assert.equal(captureSaves, 1);
assert.equal(document.querySelector('[data-view=capture]:not([hidden])'), null);
(document.activeElement ?? document).dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); await settle();
assert.equal(document.querySelector('dialog.password-library[open]'), null);
const submitted = { token: '00000000-0000-4000-8000-000000000002', origin: 'https://example.com', username: 'test' };
notify?.({ ...state(), credentialProposal: submitted }); await settle();
assert.equal(document.querySelector('dialog.password-library[open]'), null, 'suggestion must not steal focus or open a modal');
const priorReads = captureReads;
const suggestionButton = Array.from(document.querySelectorAll('button')).find(button => button.textContent === 'Save password?');
assert(suggestionButton); suggestionButton.click(); await settle();
assert(document.querySelector('[data-view=capture]:not([hidden])'));
assert(document.querySelector('input[name=password]')?.closest('[hidden]'));
assert.equal(captureReads, priorReads, 'submitted values must not be recaptured from destination page');
assert.equal(captureSaves, 1, 'opening suggestion must not save');
(document.activeElement ?? document).dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); await settle();
assert.equal(document.querySelector('[data-view=capture]:not([hidden])'), null);
(document.activeElement ?? document).dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); await settle();
assert.equal(document.querySelector('dialog.password-library[open]'), null);
notify?.({ ...state(), credentialProposal: null }); await settle();
assert(!Array.from(document.querySelectorAll('button')).some(button => button.textContent === 'Save password?'));
notify?.({ ...state(), credentialProposal: submitted }); await settle();
Array.from(document.querySelectorAll('button')).find(button => button.textContent === 'Save password?')!.click(); await settle();
styleButton('Never for this site').click(); await settle();
assert.equal(document.querySelector('[data-view=capture]:not([hidden])'), null);
assert(document.querySelector('summary')?.textContent?.includes('(1)'));
document.querySelector('summary')!.click(); await settle();
button('Allow prompts for https://example.com').click(); await settle();
assert(document.querySelector('summary')?.textContent?.includes('(0)'));
assert.equal(captureSaves, 1, 'exception changes must not save a password');
exceptionOrigins = Array.from({ length: 4096 }, (_, i) => `https://site${i}.example`);
styleButton('Reload').click(); await settle();
assert.equal(document.querySelectorAll('.credential-exceptions button').length, 100, 'exception list must bound rendered rows');
const exceptionSearch = document.querySelector<HTMLInputElement>('[aria-label="Search passwords"]')!;
exceptionSearch.value = 'site4095.example'; exceptionSearch.dispatchEvent(new window.Event('input', { bubbles: true })); await settle();
assert.equal(document.querySelectorAll('.credential-exceptions button').length, 1);
assert(document.querySelector('[aria-label="Allow prompts for https://site4095.example"]'));
(document.activeElement ?? document).dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await settle();
button('Menu').click(); await settle();
const journal = Array.from(document.querySelectorAll('button')).find(b => b.textContent === 'Request log');
assert(journal); journal.click(); await settle();
assert(commands.some(c => c.type === 'blocking.log' && c.visible));
notify?.({ ...state(), blockingLog: { tabId: 'a', entries: [{ id: 1, url: 'https://ads.example/pixel', kind: 'Image' }, { id: 2, url: 'https://tracker.example/code.js', kind: 'Script', rule: '||tracker.example^$script,third-party' }] } }); await settle();
assert.equal(document.querySelectorAll('.blocking-log-row').length, 2);
const logSearch = document.querySelector<HTMLInputElement>('[aria-label="Search requests"]')!;
logSearch.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true })); await settle();
assert(document.querySelector('.blocking-log'), 'pointer inside journal must not dismiss it');
logSearch.value = 'third-party'; logSearch.dispatchEvent(new window.Event('input', { bubbles: true })); await settle();
assert.equal(document.querySelectorAll('.blocking-log-row').length, 1);
const ruleDetails = document.querySelector('.blocking-log-row details') as HTMLDetailsElement;
assert(ruleDetails); ruleDetails.open = true;
assert(ruleDetails.textContent?.includes('||tracker.example^$script,third-party'));
const clearLog = Array.from(document.querySelectorAll('.blocking-log button')).find(b => b.textContent === 'Clear') as HTMLButtonElement;
clearLog.click(); await settle();
assert(commands.some(c => c.type === 'blocking.clear' && c.tabId === 'a'));
button('Close log').click(); await settle();
assert.equal(document.querySelector('.blocking-log'), null);
assert(commands.some(c => c.type === 'blocking.log' && !c.visible));
button('Menu').click(); await settle();
const importButton = Array.from(document.querySelectorAll('button')).find(b => b.textContent === 'Import browser data')!;
assert(importButton); importButton.click(); await settle();
assert(document.querySelector('.import-manager'));
const importAction = (text: string) => { const b = Array.from(document.querySelectorAll<HTMLButtonElement>('.import-manager button')).find(b => b.textContent === text)!; assert(b); b.click(); };
importAction('Import selected data'); await settle();
assert.equal(importCalls, 1); assert(document.querySelector('.import-result')?.textContent?.includes('3 bookmarks imported'));
importAction('Choose password CSV…'); await settle();
assert.equal(passwordImports, 1); assert(document.querySelector('.import-result')?.textContent?.includes('2 passwords imported'));
importAction('Done'); await settle();
assert(!document.querySelector('.import-manager')); assert.equal(importDismissed, 3);
notify?.({ ...state(), credentialAutofill: { token: '7', origin: 'https://a.example', x: 100, y: 120, items: [{ id: 'imported', origin: 'https://a.example', username: 'alice', revision: '1' }] } }); await settle();
assert(document.querySelector('.credential-autofill')?.textContent?.includes('alice'));
(document.querySelector('.credential-autofill button[data-credential-id]') as HTMLButtonElement).click(); await settle();
assert.deepEqual(autofillActions.at(-1), { token: '7', id: 'imported' });
document.querySelector('.credential-autofill button')!.focus();
(document.activeElement ?? document).dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await settle();
assert.deepEqual(autofillActions.at(-1), { token: '7', id: undefined });
notify?.({ ...state(), credentialAutofill: null }); await settle();
assert(!document.querySelector('.credential-autofill'));
// Production proxy popup: scoped mutations, matching selection and truthful failures.
proxyState.options['+auto switch']={name:'auto switch',profileType:'SwitchProfile',defaultProfileName:'direct',rules:[]};
button('Proxy switcher').click(); await settle();
const proxyControl=(id:string)=>{const b=document.getElementById(id) as unknown as HTMLButtonElement;assert(b,id);return b};
assert.equal(proxyControl('site-proxy-toggle').getAttribute('aria-checked'),'true');
assert(document.querySelector('.proxy-profile-option[aria-pressed=true]')?.textContent.includes('Proxy'));
assert.equal(document.getElementById('site-proxy-condition'),null);
assert.equal(document.querySelector('.proxy-profile-list [title="Proxy"]')?.textContent,'Proxy');
assert.equal(document.querySelector('.proxy-profile-list [title="auto switch"]')?.textContent,'auto switch');
assert.equal(document.querySelector('.proxy-profile-list small'),null,'profile options have no subtitles');
proxyControl('site-proxy-toggle').click(); await settle();
assert.equal(proxyControl('site-proxy-toggle').getAttribute('aria-checked'),'false');
assert(document.querySelector('.proxy-profile-option[aria-pressed=true]')?.textContent.includes('Direct connection'));
assert.equal(proxyState.active,'direct');
assert.deepEqual(proxyState.options[domainRulesKey],{});
proxyControl('site-proxy-undo').click(); await settle();
assert.equal(proxyControl('site-proxy-toggle').getAttribute('aria-checked'),'true');
rejectProxyWrite=true;proxyControl('site-proxy-toggle').click();await settle();
assert(document.querySelector('.proxy-popup [role=alert]')?.textContent.includes('another window'));
assert.equal(proxyControl('site-proxy-toggle').getAttribute('aria-checked'),'true');
rejectProxyWrite=false;
proxyControl('site-proxy-failures').click(); await settle();
button('Proxy cdn.example').click(); await settle();
assert.equal((proxyState.options[domainRulesKey] as Record<string,string>)['cdn.example'],'Proxy');
assert.equal((proxyState.options[domainRulesKey] as Record<string,string>)['a.example'],'Proxy');
assert(proxyControl('site-proxy-failures').textContent.includes('2'),'adding a rule must not erase failures');
assert(document.querySelector('[aria-label="Remove proxy rule for cdn.example"]'));
// Failed-host removal and undo must preserve the page's route and failure evidence.
button('Remove proxy rule for cdn.example').click();await settle();
assert.equal((proxyState.options[domainRulesKey] as Record<string,string>)['cdn.example'],undefined);
assert.equal((proxyState.options[domainRulesKey] as Record<string,string>)['a.example'],'Proxy');
assert(proxyControl('site-proxy-failures').textContent.includes('2'));
proxyControl('site-proxy-undo').click();await settle();
assert.equal((proxyState.options[domainRulesKey] as Record<string,string>)['cdn.example'],'Proxy');
// Collapsing and reopening the list does not change routes or counts.
const beforeCollapse=structuredClone(proxyState);
proxyControl('site-proxy-failures').click();await settle();
assert.equal(document.querySelector('.site-proxy-request'),null);
proxyControl('site-proxy-failures').click();await settle();
assert(document.querySelector('[aria-label="Remove proxy rule for cdn.example"]'));
assert.deepEqual(proxyState,beforeCollapse);
const directChoice=document.querySelector('.proxy-profile-list button') as HTMLButtonElement;directChoice.click();await settle();
assert(!document.querySelector('.proxy-popup'));
button('Proxy switcher').click();await settle();
assert.equal(proxyControl('site-proxy-toggle').getAttribute('aria-checked'),'false');
assert.equal((proxyState.options[domainRulesKey] as Record<string,string>)['cdn.example'],'Proxy');
button('Proxy switcher').click();await settle();
proxyState={revision:proxyState.revision+1,active:'direct',options:{schemaVersion:2}};
button('Proxy switcher').click();await settle();
assert(proxyControl('site-proxy-toggle').disabled,'no configured proxy means no enabled toggle action');
proxyControl('site-proxy-failures').click();await settle();
assert(button('Proxy cdn.example').disabled,'failed-host proxy action also needs a configured proxy');
button('Proxy switcher').click();await settle();
rejectProxySite=true;
const beforeFailedSite=structuredClone(proxyState);
button('Proxy switcher').click();await settle();
assert(document.querySelector('.proxy-popup [role=alert]')?.textContent.includes('Page changed'));
for(const choice of document.querySelectorAll<HTMLButtonElement>('.proxy-profile-list button')) {assert(choice.disabled);choice.click();}
await settle();assert.deepEqual(proxyState,beforeFailedSite,'failed site lookup must never change global routing');
button('Proxy switcher').click();await settle();
// Every shipped arrangement preserves keyed tab/group nodes and a stable URL input.
const layouts = [
  {preset:'classic',side:'left',address:'top'}, {preset:'bottom',side:'left',address:'bottom'},
  ...['left','right'].flatMap(side=>[{preset:'compact',side,address:'top'},...['top','bottom'].map(address=>({preset:'sidebar',side,address}))]),
];
const paletteFavicon = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
for (const chromeLayout of layouts) {
  const next = () => ({...state(),preferences:{...preferences,layout:['sidebar','compact'].includes(chromeLayout.preset)?'vertical':'horizontal',chromeLayout},tabs:[tab('a'),{...tab('b'),parentId:'a',favicon:paletteFavicon}]});
  notify?.(next());await settle();
  const row=document.querySelector('[data-tab-id=a]');
  const group=document.querySelector('[data-tab-id=b]');
  assert(group?.parentElement?.classList.contains('tree-child'));
  const compact=chromeLayout.preset==='compact';
  // Native Ctrl+L and in-shell Ctrl+L share this production focus path.
  window.dispatchEvent(new window.Event('derpbird-focus-address'));await settle();
  const input=document.querySelector<HTMLInputElement>(compact?'#palette-location':'#location')!;
  assert(input,`missing address input for ${JSON.stringify(chromeLayout)}`);
  assert.equal(document.activeElement,input);
  if (compact) assert.equal(document.querySelectorAll('#palette-results [role=option]').length, 0, 'address palette must not offer open-tab switches');
  input.value='typed.example';input.dispatchEvent(new window.Event('input',{bubbles:true}));await settle();
  if (compact) {
    const suggestQuery = [...commands].reverse().find(c => c.type === 'browser.suggest')?.query;
    assert(typeof suggestQuery === 'number');
    notify?.({...next(), addressSuggestions: { query: suggestQuery, items: [{ title: 'Typed', text: 'https://typed.example/', source: 'history', favicon: paletteFavicon }] }});await settle();
    assert.equal(document.querySelector('#palette-results .suggestion-favicon')?.getAttribute('src'), paletteFavicon);
  }
  window.dispatchEvent(new window.Event('derpbird-focus-address'));await settle();
  assert.equal(input.value,'typed.example','repeated Ctrl+L preserves the draft');
  assert.equal(input.selectionStart,0);assert.equal(input.selectionEnd,input.value.length);
  input.setSelectionRange(3,7);
  notify?.(next());await settle();
  assert.equal(document.querySelector(compact?'#palette-location':'#location'),input,'native updates must not replace the input');
  assert.equal(document.activeElement,input,'native updates must not steal focus');
  assert.equal(input.value,'typed.example');assert.equal(input.selectionStart,3);assert.equal(input.selectionEnd,7);
  assert.equal(document.querySelector('[data-tab-id=a]'),row,'layout snapshots retain tab nodes');
  assert.equal(document.querySelector('[data-tab-id=b]'),group,'layout snapshots retain group nodes');
  if(compact){
    assert.equal(document.querySelectorAll('.address-suggestions').length,0,'compact mode has only one suggestion surface');
    input.dispatchEvent(new window.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));await settle();
    assert(!document.querySelector('.address-palette'));
    button('Open address palette').click();await settle();
    assert(document.querySelector('.address-palette'));
    button('Close address palette').click();await settle();
    assert(!document.querySelector('.address-palette'));
  } else {
    input.dispatchEvent(new window.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));await settle();
  }
}
window.dispatchEvent(new window.Event('pagehide')); await settle();
assert(unsubscribed, 'page teardown must unsubscribe native bridge');
await window.happyDOM.close();
console.log('Built UI DOM checks passed: native events, keyed rows, layout, navigation, menu, shortcuts, teardown.');
