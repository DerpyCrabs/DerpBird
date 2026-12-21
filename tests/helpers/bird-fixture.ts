import { projectTabMove } from '../../src/browser/tab-tree';
import { layoutFromSettings, layoutToSettings } from '../../src/browser/chrome-layout';
import type { NativePort, Command, Tab, BrowserSnapshot, SplitView, VideoSuperResolutionMode } from '../../src/browser/protocol';

type MutableTab = { -readonly [K in keyof Tab]: Tab[K] };
type CanDrop = (tabs: readonly Tab[], source: string, target: string, placement: 'before' | 'inside' | 'after') => boolean;

/** Stateful native boundary fixture for unit tests. */
export function createBirdFixture(layout: 'horizontal' | 'vertical', canDrop: CanDrop) {
  let serial = 0, revision = 1, activeTabId: string | null = 'research';
  const preferences = {
    layout,
    sidebarWidth: 240,
    wrapTabs: false,
    theme: 'dark' as 'dark' | 'light',
    alwaysClose: true,
    videoSuperResolution: 'adaptive' as VideoSuperResolutionMode,
    chromeLayout: layoutFromSettings({ verticalTabsEnabled: layout === 'vertical' }),
  };
  const makeTab = (id: string, title: string, url = 'about:blank', privateTab = false): MutableTab => ({
    id, title, url, private: privateTab, loading: false, canGoBack: false, canGoForward: false, pinned: false, audible: false, muted: false,
  });
  let tabs: MutableTab[] = ['Research notes', 'Accessibility checklist', 'Release planning'].map((title, i) =>
    makeTab(['research', 'accessibility', 'release'][i]!, title, `https://example.test/${i}`),
  );
  let dialog: BrowserSnapshot['dialog'];
  let addressSuggestions: BrowserSnapshot['addressSuggestions'];
  let splits: SplitView[] = [];
  const pair = (id: string) => splits.find(s => s.firstTabId === id || s.secondTabId === id);
  const dissolve = (id: string) => { splits = splits.filter(s => s !== pair(id)); };
  const closed: MutableTab[][] = [];
  const listeners = new Set<(s: unknown) => void>();
  const snapshot = (): BrowserSnapshot =>
    structuredClone({ version: 1, revision, dialog, preferences, activeTabId, tabs, splits, addressSuggestions, workspaces: workspaces() as BrowserSnapshot['workspaces'] });
  const get = (id: string) => {
    const tab = tabs.find(t => t.id === id);
    if (!tab) throw Error('Unknown fixture tab ' + id);
    return tab;
  };
  const block = (id: string) => tabs.filter(t => t.id === id || t.parentId === id);
  const end = (id: string) => {
    let i = tabs.findIndex(t => t.id === id);
    while (tabs[i + 1]?.parentId === id) i++;
    return i + 1;
  };
  function remove(ids: Set<string>, remember = true) {
    const activeSplit = activeTabId ? pair(activeTabId) : undefined;
    if (activeSplit && activeTabId && ids.has(activeTabId)) {
      const survivor = activeSplit.firstTabId === activeTabId ? activeSplit.secondTabId : activeSplit.firstTabId;
      if (!ids.has(survivor)) activeTabId = survivor;
    }
    splits = splits.filter(s => !ids.has(s.firstTabId) && !ids.has(s.secondTabId));
    const index = tabs.findIndex(t => t.id === activeTabId);
    if (remember) closed.push(structuredClone(tabs.filter(t => ids.has(t.id))));
    tabs = tabs.filter(t => !ids.has(t.id));
    tabs.forEach(t => { if (t.parentId && ids.has(t.parentId)) delete t.parentId; });
    if (!tabs.some(t => t.id === activeTabId)) activeTabId = tabs[Math.min(index, tabs.length - 1)]?.id ?? null;
  }
  function move(id: string, targetId: string, placement: 'before' | 'inside' | 'after') {
    const source = get(id), target = get(targetId);
    if (source.private !== target.private || !canDrop(tabs, id, targetId, placement)) throw Error('Invalid fixture tab move');
    ({ tabs, splits } = projectTabMove(tabs, splits, id, targetId, placement));
  }
  const port: NativePort = {
    version: 1,
    snapshot: async () => snapshot(),
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    async request(command: Command) {
      const c = command;
      if (c.type === 'shell.viewport') return;
      switch (c.type) {
        case 'workspace.switch': switchWorkspace(c.id); return;
        case 'workspace.create': createWorkspace(c.name, c.icon, c.color); return;
        case 'dialog.answer': dialog = undefined; publish(); return;
        case 'dialog.edit':
          if (dialog) dialog = dialog.kind === 'processes' ? { ...dialog, processes: dialog.processes?.filter(p => String(p.id) !== c.value) } : { ...dialog, value: c.value };
          publish(); return;
        case 'workspace.update': {
          const w = spaces.find(w => w.id === c.id);
          if (!w) throw Error('Unknown workspace');
          Object.assign(w, { name: c.name, icon: c.icon, color: c.color });
          publish(); return;
        }
        case 'tab.split': {
          const source = get(c.tabId), target = get(c.targetId);
          if (source === target || source.pinned || target.pinned || source.private !== target.private) throw Error('Invalid fixture split');
          dissolve(source.id); dissolve(target.id);
          const before = c.edge === 'left' || c.edge === 'top', first = before ? source : target, second = before ? target : source;
          tabs.forEach(t => { if (t.parentId === source.id || t.parentId === target.id) delete t.parentId; });
          delete first.parentId; delete second.parentId;
          splits.push({ id: `split-${++serial}`, firstTabId: first.id, secondTabId: second.id, axis: c.edge === 'left' || c.edge === 'right' ? 'horizontal' : 'vertical', ratio: .5 });
          activeTabId = source.id; break;
        }
        case 'split.switch': { const s = pair(c.tabId); if (!s) throw Error('No split'); splits = splits.map(x => x === s ? { ...x, axis: x.axis === 'horizontal' ? 'vertical' : 'horizontal' } : x); break; }
        case 'split.resize': { const s = pair(c.tabId); if (!s) throw Error('No split'); splits = splits.map(x => x === s ? { ...x, ratio: Math.max(.2, Math.min(.8, c.ratio)) } : x); break; }
        case 'shell.set-chrome-layout': preferences.chromeLayout = layoutFromSettings(layoutToSettings(c.layout)); preferences.layout = ['sidebar', 'compact'].includes(c.layout.preset) ? 'vertical' : 'horizontal'; break;
        case 'shell.set-layout': preferences.layout = c.layout; preferences.chromeLayout = { ...preferences.chromeLayout, preset: c.layout === 'vertical' ? 'sidebar' : 'classic', address: 'top' }; break;
        case 'shell.set-sidebar-width': preferences.sidebarWidth = c.width; break;
        case 'shell.set-always-close': preferences.alwaysClose = c.alwaysClose; break;
        case 'shell.set-appearance': preferences.theme = c.theme; preferences.alwaysClose = c.alwaysClose; break;
        case 'shell.set-wrap-tabs': preferences.wrapTabs = c.value; break;
        case 'shell.set-video-super-resolution': preferences.videoSuperResolution = c.mode; break;
        case 'tab.activate': get(c.tabId); activeTabId = c.tabId; break;
        case 'tab.create': { const t = makeTab(`new-${++serial}`, 'New tab', c.url ?? 'about:newtab', c.private); tabs.push(t); activeTabId = t.id; break; }
        case 'tab.close': get(c.tabId); remove(new Set([c.tabId])); break;
        case 'tab.close-group': get(c.tabId); remove(new Set(block(c.tabId).map(t => t.id))); break;
        case 'tab.close-others': get(c.tabId); remove(new Set(tabs.filter(t => t.id !== c.tabId && !t.pinned).map(t => t.id))); break;
        case 'tab.close-right': { const i = tabs.indexOf(get(c.tabId)); remove(new Set(tabs.slice(i + 1).filter(t => !t.pinned).map(t => t.id))); break; }
        case 'tab.reopen': {
          const restored = closed.pop();
          if (restored?.length) {
            restored.forEach(t => { if (t.parentId && !tabs.some(p => p.id === t.parentId) && !restored.some(p => p.id === t.parentId)) delete t.parentId; });
            const parent = restored[0]!.parentId;
            tabs.splice(parent ? end(parent) : tabs.length, 0, ...restored);
            activeTabId = restored[0]!.id;
          }
          break;
        }
        case 'tab.duplicate': { const t = { ...get(c.tabId), id: `new-${++serial}` }; tabs.splice(end(c.tabId), 0, t); activeTabId = t.id; break; }
        case 'tab.tree-move': move(c.tabId, c.targetId, c.placement); break;
        case 'tab.new-child': { const parent = get(pair(c.tabId)?.firstTabId ?? c.tabId); if (parent.pinned) throw Error('Pinned tabs cannot have children'); const t = makeTab(`new-${++serial}`, 'New tab', 'about:blank', parent.private); t.parentId = parent.parentId ?? parent.id; tabs.splice(end(t.parentId), 0, t); activeTabId = t.id; break; }
        case 'tab.ungroup': { const t = get(c.tabId); if (t.parentId) { const parent = t.parentId; tabs.splice(tabs.indexOf(t), 1); tabs.splice(end(parent), 0, t); delete t.parentId; } else tabs.forEach(child => { if (child.parentId === t.id) delete child.parentId; }); break; }
        case 'tab.move': { const t = get(c.tabId), target = tabs[c.index]; if (target && target !== t) move(t.id, target.id, c.index < tabs.indexOf(t) ? 'before' : 'after'); break; }
        case 'tab.pin': { dissolve(c.tabId); const t = get(c.tabId); delete t.parentId; tabs.forEach(child => { if (child.parentId === t.id) delete child.parentId; }); t.pinned = c.value; tabs = tabs.filter(x => x !== t); tabs.splice(tabs.filter(x => x.pinned).length, 0, t); break; }
        case 'tab.mute': get(c.tabId).muted = c.value; break;
        case 'tab.navigate': case 'tab.navigate-input': { const t = get(c.tabId); t.url = c.url; t.title = c.url; t.canGoBack = true; break; }
        case 'tab.reload': case 'tab.stop': get(c.tabId).loading = false; break;
        default: throw Error(`DerpBird fixture does not implement ${c.type}`);
      }
      revision++;
      const next = snapshot();
      listeners.forEach(listener => listener(structuredClone(next)));
    },
  };
  type Workspace = { id: string; name: string; icon: string; color: string; tabs: MutableTab[]; activeTabId: string | null; splits: SplitView[] };
  const spaces: Workspace[] = [{ id: 'default', name: 'Default', icon: 'research', color: 'sage', tabs: [], activeTabId, splits: [] }];
  let workspaceId = 'default';
  const saveSpace = () => { const w = spaces.find(w => w.id === workspaceId); if (w) Object.assign(w, { tabs: structuredClone(tabs), activeTabId, splits: structuredClone(splits) }); };
  const publish = () => { revision++; const next = snapshot(); listeners.forEach(listener => listener(structuredClone(next))); };
  function switchWorkspace(id: string) {
    const w = spaces.find(w => w.id === id);
    if (!w) throw Error('Unknown workspace');
    saveSpace(); workspaceId = id; tabs = structuredClone(w.tabs); activeTabId = w.activeTabId; splits = structuredClone(w.splits); addressSuggestions = undefined; publish();
  }
  function createWorkspace(name: string, icon = 'research', color = 'sage') {
    const id = `workspace-${++serial}`;
    const tab = makeTab(`new-${++serial}`, 'New tab', 'about:newtab');
    spaces.push({ id, name, icon, color, tabs: [tab], activeTabId: tab.id, splits: [] });
    switchWorkspace(id);
  }
  const workspaces = () => ({ active: workspaceId, items: spaces.map(w => ({ id: w.id, name: w.name, icon: w.icon, color: w.color, count: w.id === workspaceId ? tabs.length : w.tabs.length })) });
  return { port, snapshot, switchWorkspace, createWorkspace, workspaces, dispose() { listeners.clear(); } };
}
