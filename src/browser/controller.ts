import type { WorkspaceDraft } from './workspaces';
import { paletteItems } from './address-palette';
import { inlineCompletionFor, type InlineCompletion } from './address-suggestions';
import type { PageSources } from './page-sources';
import { Effect } from 'effect';
import { modelOwner } from 'effectweb';
import { decodeSnapshot, navigationTarget, type ScriptCommand, type BrowserPage, type BrowserSnapshot, type Command, type NativePort } from './protocol';
export type Panel = 'menu' | 'blocking' | 'vsr' | null;
export type { ChromeLayout } from './chrome-layout';
import { type ChromeLayout, verticalLayout } from './chrome-layout';
export interface EngagementMeta {
  readonly query?: string;
  readonly explicit?: boolean;
  readonly destinationKind?: 'url' | 'search';
}
export interface ShellModel {
  readonly workspaceEditor?: WorkspaceDraft | null;
  readonly chromeLayout?: ChromeLayout;
  readonly paletteNewTab?: boolean;
  readonly paletteFilter?: string;
  readonly addressPaletteOpen?: boolean;
  readonly pageSources?: PageSources;
  readonly sidebarWidth: number;
  readonly sidebarResizeWidth: number | null;
  readonly wrapTabs: boolean;
  readonly dynamicDraft: string | null;
  readonly addressInput: string | null;
  readonly findInput: string | null;
  readonly addressInline?: InlineCompletion | null;
  readonly addressSuggestionsOpen: boolean;
  readonly addressQuery: number;
  readonly addressSelection: number;
  readonly browser: BrowserSnapshot;
  readonly connected: boolean;
  readonly layout: 'vertical' | 'horizontal';
  readonly panel: Panel;
  readonly blockingSearch: string;
  readonly tabMenu: { readonly tabId: string; readonly x: number; readonly y: number } | null;
  readonly chromeMenu: { readonly x: number; readonly y: number } | null;
  readonly windowNameDialog: { readonly value: string } | null;
  readonly chromeRevealed: boolean;
  readonly error: string | null;
}
const empty: BrowserSnapshot = { version: 1, revision: -1, preferences: { layout: 'vertical' }, tabs: [], activeTabId: null };

export function createController(port?: NativePort) {
  const initialState: ShellModel = { sidebarWidth: 196, sidebarResizeWidth: null, wrapTabs: false, dynamicDraft: null, addressInput: null, findInput: null, addressInline: null, addressSuggestionsOpen: false, addressQuery: 0, addressSelection: -1, browser: empty, connected: false, layout: 'vertical', panel: null, blockingSearch: '', tabMenu: null, chromeMenu: null, windowNameDialog: null, chromeRevealed: false, error: null };
  const owner = modelOwner<ShellModel>(initialState);
  let state: ShellModel = initialState;
  let resolveReady!: () => void;
  const ready = new Promise<void>(resolve => { resolveReady = resolve; });
  let disposed = false;
  let addressInlineSuppressed = false;
  let addressExplicitSelection = false;
  let addressInitialSelected = false;
  let findEditedLocally = false;
  let pendingNavigation: { tabId: string; previousURL: string } | null = null;
  let unsubscribe: (() => void) | undefined;
  const patch = (value: Partial<ShellModel>) => {
    if (disposed) return;
    state = { ...state, ...value };
    owner.patch(value);
  };
  const report = (error: unknown) => { patch({ error: error instanceof Error ? error.message : String(error) }); resolveReady(); };
  const favicons = new Map<string, string>();
  const thumbnails = new Map<string, string>();
  const accept = (raw: unknown) => {
    if (disposed) return;
    try {
      const next = decodeSnapshot(raw);
      if (next.revision <= state.browser.revision) return;
      resolveReady();
      // Keep untouched tab objects stable across native snapshots to skip row rendering.
      const previous = new Map(state.browser.tabs.map(tab => [tab.id, tab]));
      const files = next.downloads?.map(file => {
        if (!file.thumbnailKey) return file;
        if (file.thumbnail) thumbnails.set(file.thumbnailKey, file.thumbnail);
        return {...file, thumbnail: thumbnails.get(file.thumbnailKey)};
      });
      const oldFiles = state.browser.downloads;
      const downloads = files && oldFiles && files.length === oldFiles.length && files.every((file, i) => {
        const old = oldFiles[i]!;
        return Object.keys(old).length === Object.keys(file).length && (Object.keys(file) as (keyof typeof file)[]).every(key => file[key] === old[key]);
      }) ? oldFiles : files;
      const workspaces = JSON.stringify(next.workspaces) === JSON.stringify(state.browser.workspaces) ? state.browser.workspaces : next.workspaces;
      const windowInfo = JSON.stringify(next.windowInfo) === JSON.stringify(state.browser.windowInfo) ? state.browser.windowInfo : next.windowInfo;
      const dialog = JSON.stringify(next.dialog) === JSON.stringify(state.browser.dialog) ? state.browser.dialog : next.dialog;
      const tabs = next.tabs.map(tab => {
        if (tab.faviconKey) {
          if (tab.favicon) favicons.set(tab.faviconKey, tab.favicon);
          else tab = {...tab, favicon: favicons.get(tab.faviconKey) ?? ''};
        }
        const old = previous.get(tab.id);
        return old && Object.keys(old).length === Object.keys(tab).length && (Object.keys(tab) as (keyof typeof tab)[]).every(key => old[key] === tab[key]) ? old : tab;
      });
      const nextLayout = next.preferences.chromeLayout ?? {preset: next.preferences.layout === 'vertical' ? 'sidebar' : 'classic', side:'left', address:'top'} as ChromeLayout;
      const layoutChanged = state.chromeLayout && JSON.stringify(state.chromeLayout) !== JSON.stringify(nextLayout);
      const activeChanged = next.activeTabId !== state.browser.activeTabId;
      const navigationArrived = pendingNavigation && next.tabs.some(tab => tab.id === pendingNavigation!.tabId && tab.url !== pendingNavigation!.previousURL);
      if (activeChanged || navigationArrived) {
        pendingNavigation = null;
      }
      const suggestionsMatched = next.addressSuggestions?.query === state.addressQuery;
      const closingAddress = !!(activeChanged || navigationArrived || layoutChanged);
      if (closingAddress) {
        addressInlineSuppressed = false;
        addressExplicitSelection = false;
      }
      let autoPatch: Partial<ShellModel> = {};
      if (!closingAddress && suggestionsMatched && state.addressSuggestionsOpen && !addressExplicitSelection) {
        const typed = state.addressInput ?? '';
        const top = next.addressSuggestions?.items[0];
        if (!addressInlineSuppressed && typed.trim().length > 0 && top && !top.verbatim && (top.autoSelect || top.inlineComplete)) {
          autoPatch = { addressSelection: 0, addressInline: inlineCompletionFor(typed, top) };
        } else {
          autoPatch = { addressSelection: -1, addressInline: null };
        }
      }
      const find = next.findInPage?.open && next.findInPage.tabId === next.activeTabId ? next.findInPage : null;
      const prevFind = state.browser.findInPage?.open && state.browser.findInPage.tabId === state.browser.activeTabId ? state.browser.findInPage : null;
      let findPatch: Partial<ShellModel> = {};
      if (!find) {
        findEditedLocally = false;
        if (state.findInput !== null) findPatch = { findInput: null };
      } else if (!prevFind || activeChanged || !findEditedLocally) {
        findEditedLocally = false;
        if (state.findInput !== find.query) findPatch = { findInput: find.query };
      }
      patch({ ...findPatch, ...(state.addressPaletteOpen && suggestionsMatched ? {paletteFilter: state.addressInput ?? ''} : {}), ...autoPatch, ...(closingAddress ? { addressPaletteOpen: false, addressInput: null, addressInline: null, addressSuggestionsOpen: false, addressSelection: -1, addressQuery: state.addressQuery + 1 } : {}), ...next.preferences, chromeLayout: nextLayout, ...(state.sidebarResizeWidth === next.preferences.sidebarWidth ? { sidebarResizeWidth: null } : {}), browser: { ...next, tabs, downloads, workspaces, windowInfo, dialog, addressSuggestions: suggestionsMatched ? next.addressSuggestions : state.browser.addressSuggestions }, connected: true, error: null, tabMenu: state.tabMenu && tabs.some(tab => tab.id === state.tabMenu!.tabId) ? state.tabMenu : null });
    } catch (error) { report(error); }
  };
  const send = (command: Command) => {
    if (disposed) return;
    if (!port || !state.connected) { report(new Error('Browser connection unavailable')); return; }
    const replacePending = command.type === 'shell.viewport' || command.type === 'browser.suggest' || command.type === 'split.resize' || command.type === 'tab.find-query';
    const lane = command.type === 'split.resize' ? 'split-resize' : command.type === 'shell.viewport' ? 'viewport' : command.type === 'browser.suggest' ? 'autocomplete' : command.type === 'tab.find-query' ? 'find' : 'command';
    owner.run([lane],
      Effect.tryPromise({ try: () => port.request(command.type === 'shell.viewport' ? {...command, imageDeltas: true} : command), catch: error => error }).pipe(Effect.catch(error => Effect.sync(() => report(error)))), replacePending ? 'latest-queued' : 'queue');
  };
  if (port) {
    if (port.version !== 1) report(new Error('Incompatible browser version'));
    else {
      try {
        unsubscribe = port.subscribe(accept);
        owner.run(['snapshot'], Effect.tryPromise({ try: () => port.snapshot(), catch: error => error }).pipe(
          Effect.flatMap(raw => Effect.sync(() => accept(raw))),
          Effect.catch(error => Effect.sync(() => report(error))),
        ), 'replace');
      } catch (error) { report(error); }
    }
  }
  return {
    ready,
    openWorkspaceEditor(id?: string) {
      const workspace = state.browser.workspaces?.items.find(w => w.id === id);
      patch({panel:null, tabMenu:null, workspaceEditor:workspace ? {...workspace} : {name:'',icon:'research',color:'sage'}});
    },
    editWorkspace(value: Partial<WorkspaceDraft>) { if (state.workspaceEditor) patch({workspaceEditor:{...state.workspaceEditor,...value}}); },
    closeWorkspaceEditor() { patch({workspaceEditor:null}); },
    saveWorkspace() {
      const draft = state.workspaceEditor;
      if (!draft?.name.trim()) return;
      send({type:draft.id ? 'workspace.update' : 'workspace.create', ...draft, name:draft.name.trim()});
      patch({workspaceEditor:null});
    },
    switchWorkspace(id:string) { send({type:'workspace.switch',id}); patch({workspaceEditor:null,panel:null,tabMenu:null}); },
    source: owner.source,
    reportError: report,
    state: () => state,
    setPageSources: (pageSources?: PageSources) => patch({ pageSources }),
    send,
    openTabMenu(tabId: string, x: number, y: number) {
      if (!state.browser.tabs.some(tab => tab.id === tabId)) return;
      if (state.panel === 'blocking') send({ type: 'blocking.log', visible: false });
      patch({ tabMenu: { tabId, x, y }, chromeMenu: null, panel: null });
    },
    closeTabMenu: () => patch({ tabMenu: null }),
    openChromeMenu(x: number, y: number) {
      if (state.panel === 'blocking') send({ type: 'blocking.log', visible: false });
      patch({ chromeMenu: { x, y }, tabMenu: null, panel: null });
    },
    closeChromeMenu: () => patch({ chromeMenu: null }),
    openWindowNameDialog() {
      patch({ panel: null, tabMenu: null, chromeMenu: null, windowNameDialog: { value: state.browser.windowInfo?.name ?? '' } });
    },
    editWindowName(value: string) {
      if (state.windowNameDialog) patch({ windowNameDialog: { value } });
    },
    closeWindowNameDialog: () => patch({ windowNameDialog: null }),
    saveWindowName(name?: string | null) {
      const value = name !== undefined ? name : (state.windowNameDialog?.value.trim() || null);
      send({ type: 'window.rename', name: value });
      patch({ windowNameDialog: null, chromeMenu: null, panel: null });
    },
    setChromeRevealed: (chromeRevealed: boolean) => {
      if (state.chromeRevealed !== chromeRevealed) patch({ chromeRevealed });
    },
    tabMenuAction(action: 'new-child' | 'ungroup' | 'close-group' | 'pin' | 'mute' | 'close' | 'duplicate' | 'close-others' | 'close-right' | 'previous' | 'next') {
      const tabId = state.tabMenu?.tabId;
      const index = state.browser.tabs.findIndex(tab => tab.id === tabId);
      const tab = state.browser.tabs[index];
      patch({ tabMenu: null });
      if (!tab) return;
      if (action === 'pin') send({ type: 'tab.pin', tabId: tab.id, value: !tab.pinned });
      else if (action === 'mute') send({ type: 'tab.mute', tabId: tab.id, value: !tab.muted });
      else if (action === 'new-child' || action === 'ungroup' || action === 'close-group' || action === 'close' || action === 'duplicate' || action === 'close-others' || action === 'close-right') send({ type: `tab.${action}`, tabId: tab.id });
      else {
        const split = state.browser.splits?.find(pair => pair.firstTabId === tab.id || pair.secondTabId === tab.id);
        const partnerId = split ? (split.firstTabId === tab.id ? split.secondTabId : split.firstTabId) : undefined;
        const siblings = state.browser.tabs.filter(item => item.parentId === tab.parentId && item.pinned === tab.pinned && item.id !== partnerId);
        const siblingIndex = siblings.findIndex(item => item.id === tab.id);
        const neighbor = siblings[siblingIndex + (action === 'previous' ? -1 : 1)];
        if (neighbor) send({ type: 'tab.move', tabId: tab.id, index: state.browser.tabs.indexOf(neighbor) });
      }
    },
    executeScriptCommand(command: ScriptCommand, input: MouseEvent | KeyboardEvent) {
      const tabId = state.browser.activeTabId;
      if (!tabId) return;
      send({type:'script.command',tabId,id:command.id,event:{keyboard:input.type.startsWith('key'),key:'key' in input ? input.key : '',ctrlKey:input.ctrlKey,altKey:input.altKey,shiftKey:input.shiftKey,metaKey:input.metaKey}});
      if(command.autoClose) patch({panel:null});
    },
    openPage(page: BrowserPage) {
      if (state.panel === 'blocking') send({ type: 'blocking.log', visible: false });
      send({ type: 'browser.open-page', page });
      patch({ panel: null });
    },
    previewSidebarWidth: (sidebarResizeWidth: number | null) => patch({ sidebarResizeWidth }),
    setSidebarWidth: (width: number) => send({ type: 'shell.set-sidebar-width', width }),
    setWrapTabs: (value: boolean) => send({ type: 'shell.set-wrap-tabs', value }),
    setChromeLayout(chromeLayout: ChromeLayout, scope?: 'window' | 'global') {
      if (state.connected) send(scope ? { type: 'shell.set-chrome-layout', layout: chromeLayout, scope } : { type: 'shell.set-chrome-layout', layout: chromeLayout });
      else patch({ chromeLayout, layout: verticalLayout(chromeLayout) ? 'vertical' : 'horizontal', addressPaletteOpen: false, addressSuggestionsOpen: false, addressInput: null });
    },
    resetWindowLayout() {
      send({ type: 'shell.reset-window-layout' });
      patch({ chromeMenu: null, panel: null });
    },
    selectPaletteItem(direction: number) {
      const count = paletteItems(state).length;
      if (!count) return;
      addressExplicitSelection = true;
      patch({ addressInline: null, addressSelection: state.addressSelection < 0 ? (direction < 0 ? count - 1 : 0) : (state.addressSelection + direction + count) % count });
    },
    choosePaletteItem(index: number, explicit?: boolean) {
      const item = index >= 0 ? paletteItems(state)[index] : undefined;
      const typed = (state.addressInput ?? '').trim();
      const isExplicit = explicit ?? addressExplicitSelection;
      if (state.paletteNewTab) {
        const input = (item?.text ?? state.addressInput ?? '').trim();
        if (!input) return;
        const meta: EngagementMeta = item
          ? { ...(typed ? { query: typed } : {}), ...(isExplicit ? { explicit: true } : {}), destinationKind: item.source === 'search' ? 'search' : 'url' }
          : {};
        send({ type: 'tab.create-input', url: input, private: state.browser.tabs.find(tab => tab.id === state.browser.activeTabId)?.private ?? false, ...meta });
        this.dismissAddress();
      } else {
        const meta: EngagementMeta | undefined = item
          ? { ...(typed ? { query: typed } : {}), ...(isExplicit ? { explicit: true } : {}), destinationKind: item.source === 'search' ? 'search' : 'url' }
          : undefined;
        this.navigate(item?.text ?? state.addressInput ?? '', meta);
      }
    },
    chooseAddressItem(index: number, fallbackInput: string, explicit?: boolean) {
      const suggestions = state.addressSuggestionsOpen ? state.browser.addressSuggestions?.items ?? [] : [];
      const item = index >= 0 ? suggestions[index] : undefined;
      const typed = (state.addressInput ?? fallbackInput).trim();
      const isExplicit = explicit ?? addressExplicitSelection;
      const meta: EngagementMeta | undefined = item
        ? { ...(typed ? { query: typed } : {}), ...(isExplicit ? { explicit: true } : {}), destinationKind: item.source === 'search' ? 'search' : 'url' }
        : undefined;
      this.navigate(item?.text ?? fallbackInput, meta);
    },
    acceptInlineCompletion(): boolean {
      const inline = state.addressInline;
      if (!inline) return false;
      addressInlineSuppressed = true;
      addressExplicitSelection = false;
      const query = state.addressQuery + 1;
      patch({ ...(state.addressPaletteOpen ? { paletteFilter: inline.full } : {}), addressInput: inline.full, addressInline: null, addressSuggestionsOpen: true, addressQuery: query, addressSelection: -1 });
      send({ type: 'browser.suggest', input: inline.full.slice(0, 4096), query });
      return true;
    },
    clearInlineCompletion(): boolean {
      if (!state.addressInline && state.addressSelection !== 0) return false;
      addressInlineSuppressed = true;
      addressExplicitSelection = false;
      patch({ addressInline: null, addressSelection: -1 });
      return true;
    },
    newTab() {
      if (state.chromeLayout?.preset === 'compact') this.openAddressPalette(true);
      else send({ type: 'tab.create', private: state.browser.tabs.find(tab => tab.id === state.browser.activeTabId)?.private ?? false });
    },
    openAddressPalette(newTab = false) {
      addressInlineSuppressed = false;
      addressExplicitSelection = false;
      const input = newTab ? '' : state.browser.tabs.find(tab => tab.id === state.browser.activeTabId)?.url ?? '';
      const initialInput = input === 'about:blank' || input === 'about:newtab' ? '' : input;
      addressInitialSelected = initialInput.length > 0;
      patch({ paletteNewTab: newTab, paletteFilter: input, addressPaletteOpen: true, addressInput: initialInput, addressInline: null, addressSelection: -1, addressSuggestionsOpen: false });
    },
    blurAddress() {
      addressInlineSuppressed = false;
      addressExplicitSelection = false;
      addressInitialSelected = false;
      patch({ addressInline: null, addressSuggestionsOpen: false, addressSelection: -1, addressQuery: state.addressQuery + 1 });
    },
    focusAddress(input: string) {
      if (state.addressInput === null) {
        addressInitialSelected = input.length > 0;
        patch({ addressInput: input, addressInline: null });
      }
    },
    editAddress(input: string, options?: { suppressInline?: boolean }) {
      pendingNavigation = null;
      const previousInput = state.addressInput ?? '';
      const wasInitialSelected = addressInitialSelected;
      addressInitialSelected = false;
      const isDeletion = options?.suppressInline === true
        || (!wasInitialSelected && previousInput.length > input.length && (previousInput.startsWith(input) || previousInput.endsWith(input)));
      addressInlineSuppressed = isDeletion;
      addressExplicitSelection = false;
      const query = state.addressQuery + 1;
      let nextInline: InlineCompletion | null = null;
      let nextSelection = -1;
      if (state.addressSuggestionsOpen && !addressInlineSuppressed && input.trim().length > 0) {
        if (state.addressInline && state.addressInline.full.toLocaleLowerCase().startsWith(input.toLocaleLowerCase()) && input.length < state.addressInline.full.length) {
          nextInline = { ...state.addressInline, typed: input, suffix: state.addressInline.full.slice(input.length) };
          nextSelection = 0;
        } else {
          const top = state.browser.addressSuggestions?.items[0];
          const matched = inlineCompletionFor(input, top);
          if (matched) {
            nextInline = matched;
            nextSelection = 0;
          }
        }
      }
      patch({ ...(!input.trim() ? {paletteFilter: ''} : {}), addressInput: input, addressInline: nextInline, addressSuggestionsOpen: !!input.trim(), addressQuery: query, addressSelection: nextSelection,
        // Keep a visible list stable during a new query, but never reopen old results.
        ...(!state.addressSuggestionsOpen ? { browser: { ...state.browser, addressSuggestions: undefined } } : {}) });
      send({ type: 'browser.suggest', input: input.slice(0, 4096), query });
    },
    selectAddress(direction: number) {
      const suggestions = state.browser.addressSuggestions;
      if (!suggestions?.items.length) return;
      addressExplicitSelection = true;
      patch({ addressInline: null, addressSelection: state.addressSelection < 0 ? (direction < 0 ? suggestions.items.length - 1 : 0) : (state.addressSelection + direction + suggestions.items.length) % suggestions.items.length });
    },
    dismissAddress() {
      pendingNavigation = null;
      addressInlineSuppressed = false;
      addressExplicitSelection = false;
      patch({ addressPaletteOpen: false, addressInput: null, addressInline: null, addressSuggestionsOpen: false, addressSelection: -1, addressQuery: state.addressQuery + 1 });
    },
    navigate(input: string, engagement?: EngagementMeta) {
      if (!input.trim()) return;
      try {
        const url = navigationTarget(input);
        const tabId = state.browser.activeTabId;
        pendingNavigation = tabId ? { tabId, previousURL: state.browser.tabs.find(tab => tab.id === tabId)?.url ?? '' } : null;
        addressInlineSuppressed = false;
        addressExplicitSelection = false;
        const meta = engagement
          ? {
              ...(engagement.query ? { query: engagement.query } : {}),
              ...(engagement.explicit ? { explicit: true } : {}),
              ...(engagement.destinationKind ? { destinationKind: engagement.destinationKind } : {}),
            }
          : {};
        send(tabId ? { type: 'tab.navigate-input', tabId, url: input, ...meta } : { type: 'tab.create', url, private: false });
        patch({ addressPaletteOpen: false, addressInput: input, addressInline: null, addressSuggestionsOpen: false, addressSelection: -1, addressQuery: state.addressQuery + 1 });
      } catch (error) { report(error); }
    },
    setLayout(layout: ShellModel['layout']) {
      if (state.connected) send({ type: 'shell.set-layout', layout }); else patch({ layout });
    },
    setPanel(panel: Panel) {
      if (panel === 'blocking' || state.panel === 'blocking') send({ type: 'blocking.log', visible: panel === 'blocking' });
      patch({ panel, dynamicDraft: panel === 'blocking' ? state.dynamicDraft : null, tabMenu: null, chromeMenu: null, blockingSearch: panel === 'blocking' ? state.blockingSearch : '' });
    },
    setDynamicDraft: (dynamicDraft: string) => patch({ dynamicDraft }),
    setBlockingSearch: (blockingSearch: string) => patch({ blockingSearch: blockingSearch.slice(0, 512) }),
    updateBlockingLog(clear = false) {
      const tabId = state.browser.activeTabId;
      if (tabId) send({ type: clear ? 'blocking.clear' : 'blocking.refresh', tabId });
    },
    openFind() {
      const tabId = state.browser.activeTabId;
      if (!tabId) return;
      if (state.panel === 'blocking') send({ type: 'blocking.log', visible: false });
      findEditedLocally = false;
      patch({ panel: null, tabMenu: null, chromeMenu: null });
      send({ type: 'tab.find', tabId });
    },
    editFind(query: string) {
      const tabId = state.browser.activeTabId;
      if (!tabId) return;
      const bounded = query.slice(0, 4096);
      const caseSensitive = state.browser.findInPage?.tabId === tabId ? state.browser.findInPage.caseSensitive : false;
      findEditedLocally = true;
      patch({ findInput: bounded });
      send({ type: 'tab.find-query', tabId, query: bounded, caseSensitive });
    },
    toggleFindCaseSensitive() {
      const tabId = state.browser.activeTabId;
      if (!tabId) return;
      const current = state.browser.findInPage?.tabId === tabId ? state.browser.findInPage : null;
      const query = state.findInput ?? current?.query ?? '';
      const caseSensitive = !(current?.caseSensitive ?? false);
      send({ type: 'tab.find-query', tabId, query, caseSensitive });
    },
    findNext() {
      const tabId = state.browser.activeTabId;
      if (tabId) send({ type: 'tab.find-next', tabId });
    },
    findPrevious() {
      const tabId = state.browser.activeTabId;
      if (tabId) send({ type: 'tab.find-previous', tabId });
    },
    closeFind() {
      const tabId = state.browser.activeTabId;
      findEditedLocally = false;
      patch({ findInput: null });
      if (tabId) send({ type: 'tab.find-end', tabId });
    },
    dismissError: () => patch({ error: null }),
    async close() {
      if (disposed) return;
      disposed = true;
      resolveReady();
      unsubscribe?.();
      await Effect.runPromise(owner.close());
    },
  };
}
export type ShellController = ReturnType<typeof createController>;
