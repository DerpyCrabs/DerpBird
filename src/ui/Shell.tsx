import {isNewTabPage, type VideoSuperResolutionMode} from '../browser/protocol';
import { workspaceControls, workspaceEditor } from './Workspaces';
import { AddressPalette } from './BrowserLayout';
import { ShellMenu, ShellPopover, ShellDialog, ShellSubmenu } from './Overlay';
import type { SourceKind } from '../browser/page-sources';
import { type tabUnits, shellTabLayout, splitFor } from '../browser/splits';
import type { CapturedCredential } from '../browser/credential-protocol';
import { list, view } from 'effectweb';
import { Kbd } from '@derpycrabs/ui';
import { Button } from './button';
import ArrowLeft from '@effectweb/lucide/icons/arrow-left';
import ArrowRight from '@effectweb/lucide/icons/arrow-right';
import ChevronUp from '@effectweb/lucide/icons/chevron-up';
import ChevronDown from '@effectweb/lucide/icons/chevron-down';
import RotateCw from '@effectweb/lucide/icons/rotate-cw';
import Minus from '@effectweb/lucide/icons/minus';
import Square from '@effectweb/lucide/icons/square';
import Plus from '@effectweb/lucide/icons/plus';
import X from '@effectweb/lucide/icons/x';
import Check from '@effectweb/lucide/icons/check';
import Menu from '@effectweb/lucide/icons/menu';
import Volume2 from '@effectweb/lucide/icons/volume-2';
import VolumeX from '@effectweb/lucide/icons/volume-x';
import SlidersHorizontal from '@effectweb/lucide/icons/sliders-horizontal';
import Search from '@effectweb/lucide/icons/search';
import Globe from '@effectweb/lucide/icons/globe';
import Sparkles from '@effectweb/lucide/icons/sparkles';
import History from '@effectweb/lucide/icons/history';
import Bookmark from '@effectweb/lucide/icons/bookmark';
import { inlineHintFor, suggestionDetails } from '../browser/address-suggestions';
import File from '@effectweb/lucide/icons/file';
import { tabLoader } from './tab-loader';
import type { ShellController, ShellModel } from '../browser/controller';

export function shellView(controller: ShellController, openStyles?: () => void, openScripts?: () => void, openCredentials?: (proposal?: CapturedCredential) => void, openImport?: () => void, autofill?: (token: string, id?: string) => void, openProxy?: () => void, openPageSources?: (kind: SourceKind) => void) {
  let prewarmTimer: number | undefined;
  const cancelPrewarm = () => {
    if (prewarmTimer !== undefined) {
      window.clearTimeout(prewarmTimer);
      prewarmTimer = undefined;
    }
  };
  const schedulePrewarm = (tabId: string, activeTabId: string | null) => {
    cancelPrewarm();
    if (!tabId || tabId === activeTabId) return;
    prewarmTimer = window.setTimeout(() => {
      prewarmTimer = undefined;
      controller.send({ type: 'tab.prewarm', tabId });
    }, 40);
  };
  return view<ShellModel>(model => {
    const arrangement = model.chromeLayout ?? { preset: model.layout === 'vertical' ? 'sidebar' : 'classic', side: 'left', address: 'top' };
    const compact = arrangement.preset === 'compact';
    const vertical = arrangement.preset === 'sidebar' || compact;
    const autoHide = arrangement.autoHide === true;
    const bottomAddress = arrangement.preset === 'bottom' || (arrangement.preset === 'sidebar' && arrangement.address === 'bottom');
    const windowInfo = model.browser.windowInfo;
    const dragFromNavigation = windowInfo?.clientFrame && arrangement.preset === 'sidebar' && !bottomAddress;
    const otherOpenWindows = windowInfo?.open.filter(win => !win.current) ?? [];
    const login = model.browser.credentialAutofill;
    const auth = model.browser.dialog?.kind === 'http-auth' ? model.browser.dialog : null;
    const active = model.browser.tabs.find(tab => tab.id === model.browser.activeTabId);
    const addressSuggestions = model.addressSuggestionsOpen && model.browser.addressSuggestions ? model.browser.addressSuggestions.items : [];
    const addressValue = model.addressInput ?? ((active?.url === 'about:blank' || active?.url === 'about:newtab') ? '' : active?.url ?? '');
    const addressInline = !compact && model.addressInline && model.addressInline.typed === addressValue ? model.addressInline : null;
    const addressInlineHint = !compact && !addressInline && model.addressSelection === 0 ? inlineHintFor(addressValue, addressSuggestions[0]) : null;
    const log = model.browser.blockingLog;
    const query = model.blockingSearch.toLocaleLowerCase();
    const blocked = model.panel === 'blocking' && log?.tabId === active?.id ? log?.entries.filter(row => `${row.url} ${row.kind} ${row.rule ?? ''}`.toLocaleLowerCase().includes(query)).toReversed() ?? [] : [];
    const contextIndex = model.tabMenu ? model.browser.tabs.findIndex(tab => tab.id === model.tabMenu?.tabId) : -1;
    const contextTab = model.browser.tabs[contextIndex];
    const contextSplit = splitFor(model.browser, contextTab?.id);
    const contextPartnerId = contextSplit && contextTab ? (contextSplit.firstTabId === contextTab.id ? contextSplit.secondTabId : contextSplit.firstTabId) : undefined;
    const contextSiblings = contextTab ? model.browser.tabs.filter(tab => tab.parentId === contextTab.parentId && tab.pinned === contextTab.pinned && tab.id !== contextPartnerId) : [];
    const contextSiblingIndex = contextSiblings.findIndex(tab => tab.id === contextTab?.id);
    const { pinned, regular, parents, groupEnd } = shellTabLayout(model.browser);
    const activeSplit = splitFor(model.browser, active?.id);
    const activeFind = active && model.browser.findInPage?.open && model.browser.findInPage.tabId === active.id ? model.browser.findInPage : null;
    const findQuery = activeFind ? (model.findInput ?? activeFind.query) : '';
    const findHasQuery = findQuery.length > 0;
    const findTotal = activeFind && findHasQuery ? activeFind.totalMatchCount : undefined;
    const findNoMatches = findTotal === 0;
    const findCountLabel = findTotal === undefined ? '' : findTotal === 0 ? 'No matches' : `${activeFind!.currentMatchIndex + 1} / ${findTotal}`;
    const canStepFind = findHasQuery && findTotal !== 0;
    const findBarStyle = activeSplit
      ? activeSplit.axis === 'horizontal'
        ? active?.id === activeSplit.firstTabId
          ? { '--split-ratio': activeSplit.ratio, right: 'calc((1 - var(--split-ratio)) * (100% - 6px) + 6px + 14px)', maxWidth: 'calc(var(--split-ratio) * (100% - 6px) - 28px)' }
          : { '--split-ratio': activeSplit.ratio, maxWidth: 'calc((1 - var(--split-ratio)) * (100% - 6px) - 28px)' }
        : active?.id === activeSplit.secondTabId
          ? { '--split-ratio': activeSplit.ratio, top: 'calc(var(--split-ratio) * (100% - 6px) + 6px + 10px)' }
          : undefined
      : undefined;
    const openTabMenu = (tabId: string, x: number, y: number) => {
      controller.openTabMenu(tabId, Math.max(8, Math.min(x, window.innerWidth - 250)), Math.max(8, Math.min(y, window.innerHeight - 240)));

    };
    const openChromeMenu = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest('.tab, [data-workspace-trigger], .haz-workspace-menu, input, textarea, [role="menuitem"]')) return;
      event.preventDefault();
      event.stopPropagation();
      controller.openChromeMenu(
        Math.max(8, Math.min(event.clientX, window.innerWidth - 260)),
        Math.max(8, Math.min(event.clientY, window.innerHeight - 360)),
      );
    };
    const setWindowLayout = (patch: Partial<typeof arrangement>) => {
      const next = { ...arrangement, ...patch };
      controller.setChromeLayout(next, 'window');
    };
    const tabCountLabel = (count: number) => count === 0 ? 'empty' : `${count} ${count === 1 ? 'tab' : 'tabs'}`;
    const renderWindowsMenuItems = (closeMenus: () => void) => <div class="window-menu-list">
      {windowInfo && windowInfo.open.length > 1 ? <>
        <div class="menu-section-label">Open</div>
        {list(windowInfo.open, win => win.id, win => <Button role="menuitem" variant="ghost" class="window-menu-row" disabled={win.current} onClick={() => { closeMenus(); controller.send({ type: 'window.focus', windowId: win.id }); }}>
          <em class="window-row-label">{win.name || win.title || 'Window'}</em>
          <small class="window-row-meta">{win.current ? 'current' : tabCountLabel(win.tabCount)}</small>
        </Button>)}
      </> : null}
      {windowInfo?.closedNamed.length ? <>
        {windowInfo.open.length > 1 ? <hr/> : null}
        <div class="menu-section-label">Saved</div>
        {list(windowInfo.closedNamed, win => win.id, win => <div class="window-saved-row">
          <Button role="menuitem" variant="ghost" class="window-menu-row" onClick={() => { closeMenus(); controller.send({ type: 'window.reopen', windowId: win.id }); }}>
            <em class="window-row-label">{win.name}</em>
            <small class="window-row-meta">{tabCountLabel(win.tabCount)}</small>
          </Button>
          <Button variant="ghost" size="icon" class="window-forget-button" aria-label={`Forget window ${win.name}`} title="Forget saved window" onClick={event => { event.stopPropagation(); controller.send({ type: 'window.forget', windowId: win.id }); }}><X size={13}/></Button>
        </div>)}
      </> : null}
      {windowInfo?.recentlyClosed.length ? <>
        {(windowInfo.open.length > 1 || windowInfo.closedNamed.length > 0) ? <hr/> : null}
        <div class="menu-section-label">Recently closed</div>
        {list(windowInfo.recentlyClosed, win => win.id, win => <Button role="menuitem" variant="ghost" class="window-menu-row" onClick={() => { closeMenus(); controller.send({ type: 'window.reopen', windowId: win.id }); }}>
          <em class="window-row-label">{win.title || 'Closed window'}</em>
          <small class="window-row-meta">{tabCountLabel(win.tabCount)}</small>
        </Button>)}
      </> : null}
      {windowInfo?.canName ? <>
        {(windowInfo.open.length > 1 || windowInfo.closedNamed.length > 0 || windowInfo.recentlyClosed.length > 0) ? <hr/> : null}
        <Button role="menuitem" variant="ghost" class="window-menu-row" onClick={() => { closeMenus(); controller.openWindowNameDialog(); }}>
          <em class="window-row-label">{windowInfo.name ? `Rename "${windowInfo.name}"…` : 'Name this window…'}</em>
        </Button>
        <Button role="menuitem" variant="ghost" class="window-menu-row" aria-checked={windowInfo.isPrimary} onClick={() => { closeMenus(); controller.send({ type: 'window.set-primary', value: !windowInfo.isPrimary }); }}>
          <em class="window-row-label">Default for external links</em>
          {windowInfo.isPrimary ? <Check size={14} class="menu-check-icon"/> : null}
        </Button>
      </> : null}
    </div>;
    const tabCommand = (type: 'tab.inspect' | 'tab.back' | 'tab.forward' | 'tab.reload' | 'tab.stop' | 'tab.find' | 'tab.bookmark' | 'tab.site-settings' | 'tab.zoom-in' | 'tab.zoom-out' | 'tab.zoom-reset') => {
      if (active) controller.send({ type, tabId: active.id });
    };
    const renderTabUnit = (unit: ReturnType<typeof tabUnits>[number]) => <div class={`tab-unit ${unit.tabs.every(tab => tab.pinned) ? 'pinned-tab-unit' : ''} ${unit.tabs.length === 2 ? 'split-tab' : ''}`}>{list(unit.tabs, tab => tab.id, tab => <div class={`tab ${unit.tabs.some(member => member.id === model.browser.activeTabId) ? 'active' : ''} ${tab.parentId ? 'tree-child' : ''} ${parents.has(tab.id) ? 'tree-root' : ''}`}
            data-group={tab.parentId ?? (parents.has(tab.id) ? tab.id : undefined)}
            data-group-end={groupEnd.has(tab.id) ? 'true' : undefined}
            draggable={false} onAuxClick={event => { if (event.button === 1) { event.preventDefault(); controller.send({ type: 'tab.close', tabId: tab.id }); } }} onContextMenu={event => { event.preventDefault(); openTabMenu(tab.id, event.clientX, event.clientY); }}>

            <button type="button" role="tab" aria-label={tab.title || 'New tab'} aria-busy={tab.loading} data-tab-id={tab.id} onKeyDown={event => {
              if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
                event.preventDefault(); const rect = event.currentTarget.getBoundingClientRect(); openTabMenu(tab.id, rect.left, rect.bottom);
                return;
              }
              if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
              const previousKey = model.layout === 'vertical' ? 'ArrowUp' : 'ArrowLeft';
              const nextKey = model.layout === 'vertical' ? 'ArrowDown' : 'ArrowRight';
              if (![previousKey, nextKey, 'Home', 'End'].includes(event.key)) return;
              event.preventDefault();
              const tabs = Array.from(event.currentTarget.closest('[role=tablist]')!.querySelectorAll<HTMLButtonElement>('[role=tab]'));
              const index = tabs.indexOf(event.currentTarget);
              const target = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (index + (event.key === previousKey ? -1 : 1) + tabs.length) % tabs.length;
              // Focus follows the keyboard immediately; selection remains native-authoritative.
              tabs[target]?.focus();
              const tabId = tabs[target]?.dataset.tabId;
              if (tabId) controller.send({ type: 'tab.activate', tabId, focus: 'tab' });
            }} tabindex={tab.id === model.browser.activeTabId ? 0 : -1} aria-selected={tab.id === model.browser.activeTabId} onPointerEnter={() => schedulePrewarm(tab.id, model.browser.activeTabId)} onPointerLeave={cancelPrewarm} onClick={() => { cancelPrewarm(); controller.send({ type: 'tab.activate', tabId: tab.id }); }} title={model.tabMenu ? undefined : `${tab.title || 'New tab'}\n${tab.url}`}>
              <span class="tab-icon" aria-hidden="true">{tab.loading ? <canvas class="tab-loading" width={16} height={16} use={tabLoader}/> : tab.favicon ? <img class="tab-favicon" src={tab.favicon} alt=""/> : <File class="tab-placeholder" size={16}/>}</span>
              <span class="tab-title">{tab.title || 'New tab'}</span>{tab.muted ? <VolumeX class="tab-audio" size={13} aria-label="Muted"/> : tab.audible ? <Volume2 class="tab-audio" size={13} aria-label="Playing audio"/> : null}{tab.private ? <span aria-label="Private">◈</span> : null}
            </button>
            {!tab.pinned ? <button type="button" class="close-tab" aria-label={`Close ${tab.title || 'tab'}`} onClick={() => controller.send({ type: 'tab.close', tabId: tab.id })}><X size={13}/></button> : null}
          </div>)}</div>;
    const pins = pinned.length;
    // Compact puts the eight navigation buttons in the sidebar above the address.
    const minimumSidebarWidth = compact ? 256 : 120;
    const sidebarWidth = Math.max(minimumSidebarWidth, model.sidebarResizeWidth ?? model.sidebarWidth);
    const columns = Math.max(1, Math.min(6, pins, model.layout === 'horizontal' ? 6 : Math.floor((sidebarWidth - 8) / 36)));
    const showNewTabChrome = !activeSplit && isNewTabPage(active);
    const chromeLock = model.addressSuggestionsOpen || model.addressPaletteOpen || model.addressInput !== null || !!model.panel || !!model.tabMenu || !!model.chromeMenu || !!model.workspaceEditor || !!model.windowNameDialog || !!auth || showNewTabChrome;
    const chromeShown = !autoHide || model.chromeRevealed || chromeLock;
    return <main class={`shell ${pins > columns ? 'has-pin-rows' : ''} ${model.layout} ${model.wrapTabs ? 'wrap-tabs' : ''} ${model.chromeLayout ? `chrome-layout tabs-${arrangement.side} ${bottomAddress ? 'address-bottom' : ''} ${compact ? 'compact-chrome' : ''}` : ''} ${autoHide ? 'auto-hide-chrome' : ''} ${autoHide && chromeShown ? 'chrome-revealed' : ''}`} style={{ '--pin-columns': columns, '--sidebar-width': `${sidebarWidth}px`, '--sidebar-min-width': `${minimumSidebarWidth}px` }}>
      <div id="style-manager-host"/>
      {autoHide && !chromeShown ? <>
        {vertical ? <div class={`chrome-edge-trigger edge-${arrangement.side}`} data-edge-trigger={arrangement.side} aria-hidden="true"/> : null}
        {!vertical || (arrangement.preset === 'sidebar' && !bottomAddress) ? <div class="chrome-edge-trigger edge-top" data-edge-trigger="top" aria-hidden="true"/> : null}
        {bottomAddress ? <div class="chrome-edge-trigger edge-bottom" data-edge-trigger="bottom" aria-hidden="true"/> : null}
      </> : null}
      <header class="navigation" data-window-drag={dragFromNavigation ? 'true' : undefined} onContextMenu={openChromeMenu}>
        <Button variant="ghost" size="icon" aria-label="Back" title="Back (Alt+Left)" disabled={!active?.canGoBack} onClick={() => tabCommand('tab.back')}><ArrowLeft size={17}/></Button>
        <Button variant="ghost" size="icon" aria-label="Forward" title="Forward (Alt+Right)" disabled={!active?.canGoForward} onClick={() => tabCommand('tab.forward')}><ArrowRight size={17}/></Button>
        <Button variant="ghost" size="icon" aria-label={active?.loading ? 'Stop' : 'Reload'} title={active?.loading ? 'Stop loading (Esc)' : 'Reload (Ctrl+R)'} disabled={!active} onClick={() => tabCommand(active?.loading ? 'tab.stop' : 'tab.reload')}>{active?.loading ? <X size={17}/> : <RotateCw size={17}/>}</Button>
        <form class="address" hidden={compact} onSubmit={event => {
          event.preventDefault();
          const input = event.currentTarget.elements.namedItem('location') as HTMLInputElement;
          controller.chooseAddressItem(model.addressSelection, input.value);
        }}>
          <Button type="button" variant="ghost" size="icon" class="site-settings" aria-label="Site settings" title="Site permissions and security" disabled={!active || !/^https?:/.test(active.url)} onClick={() => tabCommand('tab.site-settings')}><SlidersHorizontal size={15}/></Button>
          <div class="address-input-wrap">
            {addressInline ? <div class="address-inline-ghost" aria-hidden="true"><span class="inline-mirror">{addressInline.typed}</span><span class="inline-suffix">{addressInline.suffix}</span></div>
              : addressInlineHint ? <div class="address-inline-ghost" aria-hidden="true"><span class="inline-mirror">{addressValue}</span><span class="inline-hint"> — {addressInlineHint}</span></div> : null}
            <input id="location" name="location" aria-label="Address or search" placeholder="Search or enter address" value={addressValue} onFocus={event => controller.focusAddress(event.currentTarget.value)} onInput={event => controller.editAddress(event.currentTarget.value)} onKeyDown={event => {
              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); controller.selectAddress(event.key === 'ArrowDown' ? 1 : -1); }
              else if (event.key === 'Escape') { event.preventDefault(); controller.dismissAddress(); }
              else if (event.key === 'Tab' && addressInline) { event.preventDefault(); controller.acceptInlineCompletion(); }
              else if (event.key === 'ArrowRight' && addressInline && event.currentTarget.selectionStart === event.currentTarget.value.length && event.currentTarget.selectionEnd === event.currentTarget.value.length) { event.preventDefault(); controller.acceptInlineCompletion(); }
              else if (event.key === 'Delete' && (addressInline || model.addressSelection === 0) && event.currentTarget.selectionStart === event.currentTarget.value.length && event.currentTarget.selectionEnd === event.currentTarget.value.length) { event.preventDefault(); controller.clearInlineCompletion(); }
            }} role="combobox" aria-expanded={addressSuggestions.length > 0} aria-controls="address-suggestions" aria-autocomplete="both" aria-activedescendant={model.addressSelection >= 0 ? `address-option-${model.addressSelection}` : undefined} autocomplete="off" spellcheck={false}/>
          </div>
          {!compact && addressSuggestions.length ? <ShellPopover side={bottomAddress ? 'top' : 'bottom'} class="address-suggestions" aria-label="Address suggestions" initialFocus={false} trigger={() => document.getElementById('location')} onDismiss={reason => reason === 'escape-key' ? controller.dismissAddress() : controller.blurAddress()}><div id="address-suggestions" role="listbox">{list(addressSuggestions, item => item.text, (item, index) => <button type="button" role="option" id={`address-option-${index}`} aria-selected={model.addressSelection === index} onPointerDown={event => event.preventDefault()} onClick={() => controller.chooseAddressItem(index, item.text, true)}><span class="suggestion-icon" aria-hidden="true">{item.favicon ? <img class="suggestion-favicon" src={item.favicon} alt=""/> : item.source === 'history' ? <History size={16}/> : item.source === 'bookmark' ? <Bookmark size={16}/> : item.source === 'settings' ? <SlidersHorizontal size={16}/> : item.source === 'search' ? <Search size={16}/> : <Globe size={16}/>}</span><span class="suggestion-copy"><strong>{item.title}</strong><small>{suggestionDetails(item)}</small></span><span class="suggestion-enter" aria-hidden="true">↵</span></button>)}</div></ShellPopover> : null}
        </form>
        {windowInfo?.sharingDisplay ? <Button variant="ghost" class="stop-sharing" aria-label="Stop sharing" title="Stop sharing this window’s display streams" onClick={() => controller.send({ type: 'window.stop-sharing' })}><Square size={10} fill="currentColor"/>{compact ? null : <span>Stop sharing</span>}</Button> : null}
        {model.browser.credentialProposal && openCredentials ? <Button variant="ghost" class="credential-suggestion" title={`Password for ${model.browser.credentialProposal.origin}`} onClick={() => openCredentials(model.browser.credentialProposal!)}>Save password?</Button> : null}
        <Button variant="ghost" size="icon" class="proxy-switcher-button" aria-label="Proxy switcher" aria-haspopup="dialog" title={`Proxy · ${model.browser.proxyProfile === 'direct' ? 'Direct connection' : model.browser.proxyProfile === 'system' || !model.browser.proxyProfile ? 'System proxy' : model.browser.proxyProfile}`} disabled={!model.connected || !openProxy || !!active?.private} onClick={() => { controller.setPanel(null); openProxy?.(); }}><Globe size={17}/>{model.browser.proxyProfile && !['direct', 'system'].includes(model.browser.proxyProfile) ? <span class="proxy-active-dot"/> : null}</Button>
        {(() => {
          const vsrMode = model.browser.preferences.videoSuperResolution ?? 'adaptive';
          const vsr = model.browser.videoSuperResolution;
          const vsrActive = !!vsr?.active && vsrMode !== 'off';
          const vsrTitle = vsrActive
            ? `RTX Video Super Resolution · Active (${vsr!.inputWidth}×${vsr!.inputHeight} → ${vsr!.outputWidth}×${vsr!.outputHeight}, Q${vsr!.effectiveQuality}, ${vsr!.costMs.toFixed(1)} ms)`
            : vsrMode === 'off'
              ? 'RTX Video Super Resolution · Off'
              : `RTX Video Super Resolution · ${vsrMode[0].toUpperCase() + vsrMode.slice(1)}`;
          return <Button variant="ghost" size="icon" class={`vsr-switcher-button${vsrActive ? ' is-active' : ''}${vsrMode === 'off' ? ' is-off' : ''}`} aria-label="Video Super Resolution" aria-controls="vsr-menu-popup" aria-haspopup="dialog" aria-expanded={model.panel === 'vsr'} title={vsrTitle} disabled={!model.connected} onClick={() => controller.setPanel(model.panel === 'vsr' ? null : 'vsr')}><Sparkles size={17}/>{vsrActive ? <span class="vsr-active-dot"/> : null}</Button>;
        })()}
        <Button variant="ghost" size="icon" aria-label="Menu" aria-controls="browser-menu-popup" aria-expanded={model.panel === 'menu'} onClick={() => controller.setPanel(model.panel === 'menu' ? null : 'menu')}><Menu size={17}/></Button>
        {compact ? <button type="button" class="compact-address" id="compact-location" aria-label="Open address palette" title={active?.url || 'Search or enter address'} onClick={() => controller.openAddressPalette()}><Globe size={15}/><span>{active?.url && active.url !== 'about:blank' ? active.url.replace(/^https?:\/\//, '').split('/')[0] : 'Search or enter address'}</span><Kbd>Ctrl L</Kbd></button> : null}
      </header>
      <aside class="tabs" aria-label="Tabs" onContextMenu={openChromeMenu}>
        {windowInfo?.clientFrame && !compact && !dragFromNavigation ? <div class="client-frame">
          <div class="frame-grip" title="Move window" onMouseDown={event => { if (event.button === 0) controller.send({ type: 'window.move' }); }}/>
          <Button variant="ghost" aria-label="Minimize window" onClick={() => controller.send({ type: 'window.minimize' })}><Minus size={12} strokeWidth={3}/></Button>
          <Button variant="ghost" aria-label="Maximize or restore window" onClick={() => controller.send({ type: 'window.maximize' })}><Square size={9} strokeWidth={3}/></Button>
          <Button variant="ghost" aria-label="Close window" onClick={() => controller.send({ type: 'window.close' })}><X size={12} strokeWidth={3}/></Button>
        </div> : null}
        <div class="tab-list" role="tablist" aria-orientation={model.layout}>
          {pinned.length > 0 ? <div class="pinned-tabs">{list(pinned, unit => unit.id, renderTabUnit)}</div> : null}
          {list(regular, unit => unit.id, renderTabUnit)}
          {model.layout === 'vertical' ? <Button variant="ghost" class="new-tab" title="New tab (Ctrl+T)" aria-label="New tab" disabled={!model.connected} onClick={() => controller.newTab()}><Plus size={16}/><span class="new-tab-label">New tab</span></Button> : null}
          {model.layout === 'vertical' ? <div class="tab-list-overscroll" aria-hidden="true"/> : null}
        </div>
        {model.layout !== 'vertical' ? <Button variant="ghost" class="new-tab" title="New tab (Ctrl+T)" aria-label="New tab" disabled={!model.connected} onClick={() => controller.newTab()}><Plus size={16}/><span class="new-tab-label">New tab</span></Button> : null}
        {workspaceControls(model,controller)}
      </aside>
      <div id="sidebar-resize" role="separator" aria-label="Resize tab sidebar" aria-orientation="vertical" aria-valuemin={minimumSidebarWidth} aria-valuemax={600} aria-valuenow={sidebarWidth} tabindex={model.layout === 'vertical' ? 0 : -1} title="Drag to resize · double-click to reset"/>
      <section id="content-surface" data-new-tab={!activeSplit && isNewTabPage(active) ? true : undefined} class="content-surface" aria-label="Page">
        {activeSplit ? <div class={`split-divider ${activeSplit.axis}`} role="separator" aria-label="Resize split" aria-orientation={activeSplit.axis === 'horizontal' ? 'vertical' : 'horizontal'} aria-valuemin={20} aria-valuemax={80} aria-valuenow={Math.round(activeSplit.ratio * 100)} tabindex={0} style={{ '--split-ratio': activeSplit.ratio }} data-tab-id={activeSplit.firstTabId}/> : null}
        <div class="split-drag-surface" hidden={true}/>
        {activeFind ? <div class={`find-bar ${findNoMatches ? 'no-matches' : ''}`} role="search" aria-label="Find in page" style={findBarStyle} onKeyDown={event => {
          if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); controller.closeFind(); }
        }}>
          <div class="find-field">
            <Search class="find-icon" size={14} aria-hidden="true"/>
            <input id="find-in-page-input" type="text" aria-label="Find in page" placeholder="Find in page" value={findQuery} autocomplete="off" spellcheck={false} onInput={event => controller.editFind(event.currentTarget.value)} onKeyDown={event => {
              if (event.key === 'Enter') { event.preventDefault(); event.shiftKey ? controller.findPrevious() : controller.findNext(); }
            }}/>
            {findCountLabel ? <span class={`find-count ${findNoMatches ? 'no-matches' : ''}`} aria-live="polite">{findCountLabel}</span> : null}
          </div>
          <Button variant="ghost" size="icon" class="find-action" aria-label="Previous match" title="Previous match (Shift+Enter)" disabled={!canStepFind} onClick={() => controller.findPrevious()}><ChevronUp size={15}/></Button>
          <Button variant="ghost" size="icon" class="find-action" aria-label="Next match" title="Next match (Enter)" disabled={!canStepFind} onClick={() => controller.findNext()}><ChevronDown size={15}/></Button>
          <Button variant="ghost" size="icon" class="find-action find-case" aria-label="Match case" title="Match case" aria-pressed={activeFind.caseSensitive} onClick={() => controller.toggleFindCaseSensitive()}>Aa</Button>
          <span class="find-sep" aria-hidden="true"/>
          <Button variant="ghost" size="icon" class="find-action" aria-label="Close find" title="Close (Esc)" onClick={() => controller.closeFind()}><X size={14}/></Button>
        </div> : null}
        {!model.connected ? <div class="welcome"><div class="mark">d<span>b</span></div><h1>New tab</h1><p>Open the desktop browser.</p><p class="subtle">Browser connection unavailable.</p></div> : null}
      </section>
      {workspaceEditor(model,controller)}
      {compact && model.addressPaletteOpen ? AddressPalette({ model, controller }) : null}
      {login && autofill ? <ShellMenu class="credential-autofill" aria-label="Saved logins" initialFocus={false} anchor={{ getBoundingClientRect: () => new DOMRect(login.x, login.y, 280, 0) }} onDismiss={() => autofill(login.token)}>
        <header><span>Saved logins</span></header>
        <div class="credential-autofill-items">{list(login.items, entry => entry.id, entry => <Button variant="ghost" role="menuitem" data-credential-id={entry.id} onClick={() => autofill(login.token, entry.id)}>{entry.username || 'No username'}</Button>)}</div>
        <small>{login.origin}</small>
      </ShellMenu> : null}
      {model.tabMenu && contextTab ? <ShellMenu class="tab-menu" aria-label="Tab actions" initialFocus="surface" trigger={() => Array.from(document.querySelectorAll<HTMLElement>('[role=tab]')).find(tab => tab.dataset.tabId === contextTab.id)} anchor={{ getBoundingClientRect: () => new DOMRect(model.tabMenu!.x, model.tabMenu!.y, 0, 0) }} onDismiss={() => controller.closeTabMenu()}>
        {contextSplit ? <Button variant="ghost" role="menuitem" onClick={() => { controller.closeTabMenu(); controller.send({ type: 'split.switch', tabId: contextTab.id }); }}>{contextSplit.axis === 'horizontal' ? 'Switch to top and bottom' : 'Switch to side by side'}</Button> : null}
        {contextTab.parentId || parents.has(contextTab.id) ? <Button variant="ghost" role="menuitem" onClick={() => controller.tabMenuAction('ungroup')}>{contextTab.parentId ? 'Move out of group' : 'Ungroup tabs'}</Button> : null}
        {contextSplit || contextTab.parentId || parents.has(contextTab.id) ? <hr/> : null}
        <Button variant="ghost" role="menuitem" onClick={() => controller.tabMenuAction('duplicate')}>Duplicate tab</Button>
        <Button variant="ghost" role="menuitem" onClick={() => controller.tabMenuAction('pin')}>{contextTab.pinned ? 'Unpin tab' : 'Pin tab'}</Button>
        <Button variant="ghost" role="menuitem" onClick={() => controller.tabMenuAction('mute')}>{contextTab.muted ? 'Unmute' : 'Mute'}</Button>
        <hr/>
        <Button variant="ghost" role="menuitem" disabled={contextSiblingIndex <= 0} onClick={() => controller.tabMenuAction('previous')}>{model.layout === 'vertical' ? 'Move up' : 'Move left'}</Button>
        <Button variant="ghost" role="menuitem" disabled={contextSiblingIndex >= contextSiblings.length - 1} onClick={() => controller.tabMenuAction('next')}>{model.layout === 'vertical' ? 'Move down' : 'Move right'}</Button>
        {otherOpenWindows.length > 0 ? <ShellSubmenu label="Move to window">
          {list(otherOpenWindows, win => win.id, win => <Button variant="ghost" role="menuitem" class="window-menu-row" onClick={() => { controller.closeTabMenu(); controller.send({ type: 'tab.move-to-window', tabId: contextTab.id, targetWindowId: win.id }); }}><em class="window-row-label">{win.name ? win.name : (win.title || 'Window')}</em><small class="window-row-meta">{tabCountLabel(win.tabCount)}</small></Button>)}
          {model.browser.tabs.length > 1 ? <>
            <hr/>
            <Button variant="ghost" role="menuitem" onClick={() => { controller.closeTabMenu(); controller.send({ type: 'tab.move-to-window', tabId: contextTab.id }); }}>New window</Button>
          </> : null}
        </ShellSubmenu> : (model.browser.tabs.length > 1 ? <Button variant="ghost" role="menuitem" onClick={() => { controller.closeTabMenu(); controller.send({ type: 'tab.move-to-window', tabId: contextTab.id }); }}>Move to new window</Button> : null)}
        <hr/>
        <Button variant="ghost" role="menuitem" disabled={!model.browser.tabs.some(tab => tab.id !== contextTab.id && !tab.pinned)} onClick={() => controller.tabMenuAction('close-others')}>Close other tabs</Button>
        <Button variant="ghost" role="menuitem" disabled={!model.browser.tabs.slice(contextIndex + 1).some(tab => !tab.pinned)} onClick={() => controller.tabMenuAction('close-right')}>{model.layout === 'vertical' ? 'Close tabs below' : 'Close tabs to the right'}</Button>
        <Button variant="ghost" role="menuitem" onClick={() => controller.tabMenuAction('close')}>{parents.has(contextTab.id) ? 'Close tab · keep children' : 'Close tab'}</Button>
        {parents.has(contextTab.id) ? <Button variant="ghost" role="menuitem" onClick={() => controller.tabMenuAction('close-group')}>Close entire group ({1 + model.browser.tabs.filter(tab => tab.parentId === contextTab.id).length})</Button> : null}
      </ShellMenu> : null}
      {model.chromeMenu ? <ShellMenu class="chrome-menu" aria-label="Chrome actions" initialFocus="surface" anchor={{ getBoundingClientRect: () => new DOMRect(model.chromeMenu!.x, model.chromeMenu!.y, 0, 0) }} onDismiss={() => controller.closeChromeMenu()}>
        <Button variant="ghost" role="menuitem" disabled={!model.connected} onClick={() => { controller.closeChromeMenu(); controller.newTab(); }}>New tab <Kbd>Ctrl T</Kbd></Button>
        <Button variant="ghost" role="menuitem" disabled={!model.connected} onClick={() => { controller.closeChromeMenu(); controller.send({ type: 'tab.reopen' }); }}>Reopen closed tab <Kbd>Ctrl Shift T</Kbd></Button>
        <hr/>
        <Button variant="ghost" role="menuitem" class="window-menu-row" aria-checked={autoHide} onClick={() => { controller.closeChromeMenu(); setWindowLayout({ autoHide: !autoHide }); }}><em class="window-row-label">Auto-hide tabs &amp; address bar</em>{autoHide ? <Check size={14} class="menu-check-icon"/> : null}</Button>
        <ShellSubmenu label="Window layout">
          {windowInfo?.name ? <Button variant="ghost" role="menuitem" class="window-menu-row" aria-checked={!!windowInfo.clientFrame} onClick={() => { controller.closeChromeMenu(); controller.send({ type: 'window.client-frame', value: !windowInfo.clientFrame }); }}><em class="window-row-label">Client-side decorations (CSD)</em>{windowInfo.clientFrame ? <Check size={14} class="menu-check-icon"/> : null}</Button> : null}
          <Button variant="ghost" role="menuitem" class="window-menu-row" aria-checked={arrangement.preset === 'classic'} onClick={() => { controller.closeChromeMenu(); setWindowLayout({ preset: 'classic' }); }}><em class="window-row-label">Classic</em>{arrangement.preset === 'classic' ? <Check size={14} class="menu-check-icon"/> : null}</Button>
          <Button variant="ghost" role="menuitem" class="window-menu-row" aria-checked={arrangement.preset === 'sidebar'} onClick={() => { controller.closeChromeMenu(); setWindowLayout({ preset: 'sidebar' }); }}><em class="window-row-label">Side tabs</em>{arrangement.preset === 'sidebar' ? <Check size={14} class="menu-check-icon"/> : null}</Button>
          <Button variant="ghost" role="menuitem" class="window-menu-row" aria-checked={arrangement.preset === 'bottom'} onClick={() => { controller.closeChromeMenu(); setWindowLayout({ preset: 'bottom', address: 'bottom' }); }}><em class="window-row-label">Bottom address</em>{arrangement.preset === 'bottom' ? <Check size={14} class="menu-check-icon"/> : null}</Button>
          <Button variant="ghost" role="menuitem" class="window-menu-row" aria-checked={arrangement.preset === 'compact'} onClick={() => { controller.closeChromeMenu(); setWindowLayout({ preset: 'compact' }); }}><em class="window-row-label">Compact sidebar</em>{arrangement.preset === 'compact' ? <Check size={14} class="menu-check-icon"/> : null}</Button>
          {vertical ? <>
            <hr/>
            <Button variant="ghost" role="menuitem" class="window-menu-row" aria-checked={arrangement.side === 'left'} onClick={() => { controller.closeChromeMenu(); setWindowLayout({ side: 'left' }); }}><em class="window-row-label">Tabs on left</em>{arrangement.side === 'left' ? <Check size={14} class="menu-check-icon"/> : null}</Button>
            <Button variant="ghost" role="menuitem" class="window-menu-row" aria-checked={arrangement.side === 'right'} onClick={() => { controller.closeChromeMenu(); setWindowLayout({ side: 'right' }); }}><em class="window-row-label">Tabs on right</em>{arrangement.side === 'right' ? <Check size={14} class="menu-check-icon"/> : null}</Button>
          </> : null}
          {arrangement.preset === 'sidebar' ? <>
            <hr/>
            <Button variant="ghost" role="menuitem" class="window-menu-row" aria-checked={arrangement.address === 'top'} onClick={() => { controller.closeChromeMenu(); setWindowLayout({ address: 'top' }); }}><em class="window-row-label">Address bar on top</em>{arrangement.address === 'top' ? <Check size={14} class="menu-check-icon"/> : null}</Button>
            <Button variant="ghost" role="menuitem" class="window-menu-row" aria-checked={arrangement.address === 'bottom'} onClick={() => { controller.closeChromeMenu(); setWindowLayout({ address: 'bottom' }); }}><em class="window-row-label">Address bar on bottom</em>{arrangement.address === 'bottom' ? <Check size={14} class="menu-check-icon"/> : null}</Button>
          </> : null}
          <hr/>
          <Button variant="ghost" role="menuitem" onClick={() => { controller.closeChromeMenu(); controller.setChromeLayout(arrangement, 'global'); }}>Use as default for new windows</Button>
          {windowInfo?.hasLayoutOverrides ? <Button variant="ghost" role="menuitem" onClick={() => controller.resetWindowLayout()}>Reset to default layout</Button> : null}
        </ShellSubmenu>
        {windowInfo ? <>
          <hr/>
          <ShellSubmenu label="Windows" badge={windowInfo.name} class="window-submenu">
            {renderWindowsMenuItems(() => controller.closeChromeMenu())}
          </ShellSubmenu>
        </> : null}
      </ShellMenu> : null}
      {model.panel === 'vsr' ? (() => {
        const vsrMode: VideoSuperResolutionMode = model.browser.preferences.videoSuperResolution ?? 'adaptive';
        const vsr = model.browser.videoSuperResolution;
        const vsrActive = !!vsr?.active && vsrMode !== 'off' && vsr.inputWidth > 0 && vsr.outputWidth > 0;
        const options: readonly { readonly mode: VideoSuperResolutionMode; readonly label: string }[] = [
          { mode: 'off', label: 'Off' },
          { mode: 'adaptive', label: 'Auto' },
          { mode: 'low', label: 'Low' },
          { mode: 'medium', label: 'Medium' },
          { mode: 'high', label: 'High' },
          { mode: 'ultra', label: 'Ultra' },
        ];
        const activeIndex = Math.max(0, options.findIndex(item => item.mode === vsrMode));
        const activeOption = options[activeIndex] ?? options[1]!;
        const progress = activeIndex / (options.length - 1);
        const formatRes = (width: number, height: number): string => {
          const shortSide = Math.min(width, height);
          const longSide = Math.max(width, height);
          if (longSide >= 5000 || shortSide >= 2800) return '5K';
          if (longSide >= 3800 || shortSide >= 2100) return '4K';
          if (shortSide >= 1400 && shortSide <= 1480) return '1440p';
          if (shortSide >= 1040 && shortSide <= 1120) return '1080p';
          if (shortSide >= 700 && shortSide <= 740) return '720p';
          if (shortSide >= 520 && shortSide <= 560) return '540p';
          if (shortSide >= 460 && shortSide <= 500) return '480p';
          if (shortSide >= 340 && shortSide <= 380) return '360p';
          return `${shortSide}p`;
        };
        const selectMode = (mode: VideoSuperResolutionMode) => {
          if (mode !== vsrMode) controller.send({ type: 'shell.set-video-super-resolution', mode });
        };
        const selectAtPointer = (event: PointerEvent) => {
          const track = event.currentTarget as HTMLElement;
          const rect = track.getBoundingClientRect();
          if (rect.width <= 0) return;
          const pad = 14;
          const usable = Math.max(1, rect.width - pad * 2);
          const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left - pad) / usable));
          const idx = Math.round(ratio * (options.length - 1));
          selectMode(options[idx]!.mode);
        };
        return <ShellPopover id="vsr-menu" side={bottomAddress ? 'top' : 'bottom'} class="style-manager proxy-popup vsr-popup" aria-label="Video Super Resolution" trigger={() => document.querySelector('button[aria-label="Video Super Resolution"]')} onDismiss={() => controller.setPanel(null)}>
          <div class="vsr-header">
            <span class="vsr-title">Super Resolution</span>
            {vsrActive ? <span class="vsr-upscale" title={`${vsr!.inputWidth}×${vsr!.inputHeight} → ${vsr!.outputWidth}×${vsr!.outputHeight} · Q${vsr!.effectiveQuality} · ${vsr!.costMs.toFixed(1)} ms`}><span class="vsr-upscale-dot" aria-hidden="true"/>{formatRes(vsr!.inputWidth, vsr!.inputHeight)}<span class="vsr-upscale-arrow" aria-hidden="true">→</span><strong>{formatRes(vsr!.outputWidth, vsr!.outputHeight)}</strong></span> : null}
          </div>
          <div class="vsr-control">
            <div
              class={`vsr-slider${vsrMode === 'off' ? ' is-off' : ''}`}
              role="slider"
              tabindex={0}
              aria-label="Video Super Resolution quality"
              aria-valuemin={0}
              aria-valuemax={options.length - 1}
              aria-valuenow={activeIndex}
              aria-valuetext={activeOption.label}
              style={{ '--vsr-progress': progress }}
              onPointerDown={event => {
                if (event.button !== 0) return;
                event.currentTarget.setPointerCapture?.(event.pointerId);
                selectAtPointer(event);
              }}
              onPointerMove={event => {
                if ((event.buttons & 1) !== 1) return;
                selectAtPointer(event);
              }}
              onKeyDown={event => {
                let nextIdx = -1;
                if (event.key === 'ArrowRight' || event.key === 'ArrowUp') nextIdx = Math.min(options.length - 1, activeIndex + 1);
                else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') nextIdx = Math.max(0, activeIndex - 1);
                else if (event.key === 'Home') nextIdx = 0;
                else if (event.key === 'End') nextIdx = options.length - 1;
                if (nextIdx >= 0) {
                  event.preventDefault();
                  selectMode(options[nextIdx]!.mode);
                }
              }}
            >
              <span class="vsr-slider-fill" aria-hidden="true"/>
              {list(options, item => item.mode, (item, index) => <span class={`vsr-slider-dot${index < activeIndex ? ' is-filled' : ''}${index === activeIndex ? ' is-current' : ''}`} style={{ '--dot-pos': index / (options.length - 1) }} aria-hidden="true"/>)}
              <span class="vsr-slider-thumb" aria-hidden="true"/>
            </div>
            <span class={`vsr-mode-label${vsrMode === 'off' ? ' is-off' : ''}`}>{activeOption.label}</span>
          </div>
        </ShellPopover>;
      })() : null}
      {model.panel === 'menu' ? <ShellMenu id="browser-menu" class="browser-menu" aria-label="Browser menu" trigger={() => document.querySelector('button[aria-label="Menu"]')} onDismiss={() => controller.setPanel(null)} onKeyDown={event => {
        if(event.ctrlKey || event.altKey || event.metaKey || event.key.length !== 1) return;
        const command=model.browser.scriptCommands?.find(command=>command.accessKey && command.accessKey.toLocaleLowerCase()===event.key.toLocaleLowerCase());
        if(command){event.preventDefault();controller.executeScriptCommand(command,event);}
      }}>
        <Button role="menuitem" variant="ghost" aria-label="New window" disabled={!model.connected} onClick={() => { controller.send({ type: 'window.new', private: false }); controller.setPanel(null); }}>New window <Kbd>Ctrl N</Kbd></Button>
        <Button role="menuitem" variant="ghost" aria-label="Private window" disabled={!model.connected} onClick={() => { controller.send({ type: 'window.new', private: true }); controller.setPanel(null); }}>Private window <Kbd>Ctrl Shift N</Kbd></Button>
        <Button role="menuitem" variant="ghost" disabled={!model.connected} onClick={() => { controller.send({ type: 'tab.reopen' }); controller.setPanel(null); }}>Reopen closed tab <Kbd>Ctrl Shift T</Kbd></Button>
        {windowInfo ? <ShellSubmenu label="Windows" badge={windowInfo.name} class="window-submenu">
          {renderWindowsMenuItems(() => controller.setPanel(null))}
        </ShellSubmenu> : null}
        {model.browser.workspaces ? <Button role="menuitem" variant="ghost" aria-label="New workspace" onClick={() => { controller.setPanel(null); controller.openWorkspaceEditor(); }}>New workspace</Button> : null}
        <hr/>
        <div class="zoom-controls" role="group" aria-label="Page zoom">
          <Button role="menuitem" variant="ghost" disabled={!active} aria-label="Zoom out" onClick={() => tabCommand('tab.zoom-out')}>−</Button>
          <Button role="menuitem" variant="ghost" disabled={!active} title="Reset zoom" onClick={() => tabCommand('tab.zoom-reset')}>{Math.round((active?.zoom ?? 1) * 100)}%</Button>
          <Button role="menuitem" variant="ghost" disabled={!active} aria-label="Zoom in" onClick={() => tabCommand('tab.zoom-in')}>+</Button>
        </div>
        <Button role="menuitem" variant="ghost" disabled={!active} onClick={() => controller.openFind()}>Find in page <Kbd>Ctrl F</Kbd></Button>
        <Button role="menuitem" variant="ghost" disabled={!active} onClick={() => { controller.setPanel(null); tabCommand('tab.bookmark'); }}>Bookmark page <Kbd>Ctrl D</Kbd></Button>
        <Button role="menuitem" variant="ghost" aria-label="Inspect" disabled={!active || !model.connected} onClick={() => { controller.setPanel(null); tabCommand('tab.inspect'); }}>Inspect <Kbd>F12</Kbd></Button>
        {list(['styles', 'scripts'] as const, kind => {
          const page = model.pageSources;
          const count = page && page.tabId === active?.id && page.url === active?.url ? page[kind].filter(item => item.enabled).length : 0;
          return <Button role="menuitem" variant="ghost" aria-label={kind === 'styles' ? 'Styles on this page' : 'Scripts on this page'} disabled={!model.connected || !openPageSources || !active || !!active.private}
            onClick={() => { controller.setPanel(null); openPageSources?.(kind); }}>
            {kind === 'styles' ? 'Styles on this page' : 'Scripts on this page'}{count > 0 ? <span>{count}</span> : null}
          </Button>;
        })}
        <ShellSubmenu label="Content blocking">
          <Button role="menuitem" variant="ghost" disabled={!active || !!active.private} onClick={() => { if (active) { controller.setPanel(null); controller.send({ type: 'blocking.pick', tabId: active.id }); } }}>Block element…</Button>
          <Button role="menuitem" variant="ghost" disabled={!active} onClick={() => { if (active) { controller.setPanel(null); controller.send({ type: 'blocking.zap', tabId: active.id }); } }}>Hide element until reload…</Button>
          <Button role="menuitem" variant="ghost" disabled={!model.connected || !active} onClick={() => controller.setPanel('blocking')}>Request log</Button>
        </ShellSubmenu>
        {model.browser.scriptCommands?.length ? <ShellSubmenu label="Script commands" badge={model.browser.scriptCommands.length} class="script-command-menu">
          <div class="script-command-list">{list(model.browser.scriptCommands,command=>command.id,command=><Button role="menuitem" variant="ghost" title={command.title || command.script} onClick={event=>controller.executeScriptCommand(command,event)}>
            <span><strong>{command.label}</strong><small>{command.script}</small></span>{command.accessKey?<Kbd>{command.accessKey}</Kbd>:null}
          </Button>)}</div>
        </ShellSubmenu> : null}
        <hr/>
        <Button role="menuitem" variant="ghost" aria-label="History" disabled={!model.connected} onClick={() => controller.openPage('history')}>History <Kbd>Ctrl H</Kbd></Button>
        <Button role="menuitem" variant="ghost" aria-label="Downloads" disabled={!model.connected} onClick={() => controller.openPage('downloads')}>Downloads <Kbd>Ctrl J</Kbd></Button>
        <Button role="menuitem" variant="ghost" aria-label="Bookmarks" disabled={!model.connected} onClick={() => controller.openPage('bookmarks')}>Bookmarks</Button>
        <Button role="menuitem" variant="ghost" disabled={!model.connected || !openImport || !!active?.private} onClick={() => { controller.setPanel(null); openImport?.(); }}>Import browser data</Button>
        <Button role="menuitem" variant="ghost" aria-label="Passwords" disabled={!model.connected || !openCredentials || !!active?.private} onClick={() => { controller.setPanel(null); openCredentials?.(); }}>Passwords</Button>
        <Button role="menuitem" variant="ghost" aria-label="Settings" disabled={!model.connected} onClick={() => controller.openPage('settings')}>Settings</Button>
        <hr/>
        {windowInfo?.clientFrame ? <Button role="menuitem" variant="ghost" aria-label="Close window" disabled={!model.connected} onClick={() => { controller.setPanel(null); controller.send({ type: 'window.close' }); }}>Close window</Button> : null}
        <Button role="menuitem" variant="ghost" aria-label="Quit" disabled={!model.connected} onClick={() => { controller.setPanel(null); controller.send({ type: 'app.quit' }); }}>Quit <Kbd>Ctrl Q</Kbd></Button>
      </ShellMenu> : null}
      {model.panel === 'blocking' ? <ShellDialog class="blocking-log" aria-label="Request log" onDismiss={() => controller.setPanel(null)} trigger={() => document.querySelector('button[aria-label="Menu"]')}>
        <header><div><h2>Request log</h2><p>{active?.title || 'Active tab'}{active?.private ? ' · Private' : ''}</p></div><Button variant="ghost" size="icon" aria-label="Close log" onClick={() => controller.setPanel(null)}><X size={17}/></Button></header>
        <details class="dynamic-rules"><summary>Dynamic rules</summary>
          <p>Format: source destination type action. Example: <code>* * 3p-script block</code>. Types: *, image, inline-script, 1p-script, 3p-script, 3p-frame, 3p. Actions: block, allow, noop. Changes apply to new requests.</p>
          <form onSubmit={event => { event.preventDefault(); controller.send({ type: 'blocking.dynamic-save', rules: (event.currentTarget.elements.namedItem('rules') as HTMLTextAreaElement).value }); }}>
            <textarea name="rules" aria-label="Dynamic rules" value={model.dynamicDraft ?? model.browser.dynamicRules ?? ''} onInput={event => controller.setDynamicDraft(event.currentTarget.value)} maxLength={65536} spellcheck={false}/>
            <Button type="submit" disabled={!!active?.private}>Save rules</Button>
          </form>
        </details>
        <div class="blocking-log-tools"><input aria-label="Search requests" placeholder="URL, request type or rule" value={model.blockingSearch} onInput={event => controller.setBlockingSearch(event.currentTarget.value)}/><Button variant="ghost" onClick={() => controller.updateBlockingLog()}>Reload</Button><Button variant="ghost" onClick={() => controller.updateBlockingLog(true)}>Clear</Button></div>
        <p class="blocking-log-hint">Last 128 events. Refresh to update.</p>
        <div class="blocking-log-rows">{blocked.length ? list(blocked, row => `${log?.tabId}:${row.id}`, row => <div class="blocking-log-row"><span>{row.kind}</span><div class="blocking-log-detail"><code title={row.url}>{row.url}</code>{row.rule ? <details><summary>Matched rule</summary><code>{row.rule}</code></details> : <small>{row.kind.startsWith('Request ·') ? 'Resource request' : 'No rule provided'}</small>}</div></div>) : <p class="blocking-log-empty">{query ? 'No matches' : 'No entries. Refresh after the page loads.'}</p>}</div>
      </ShellDialog> : null}
      {model.browser.filterProposal ? <ShellDialog class="blocking-log filter-picker" aria-label="Block element" onDismiss={() => controller.send({ type: 'blocking.picker-cancel', tabId: model.browser.filterProposal!.tabId })}>
        <h2>Block element</h2><p>Applies to this site. Edit it in blocker settings.</p>
        <form onSubmit={event => { event.preventDefault(); const rule = (event.currentTarget.elements.namedItem('rule') as HTMLInputElement).value; controller.send({ type: 'blocking.picker-save', tabId: model.browser.filterProposal!.tabId, rule }); }}>
          <input name="rule" aria-label="Element rule" value={model.browser.filterProposal.rule} maxLength={8192}/>
          <Button type="submit">Save rule</Button><Button type="button" variant="ghost" onClick={() => controller.send({ type: 'blocking.picker-cancel', tabId: model.browser.filterProposal!.tabId })}>Cancel</Button>
        </form>
      </ShellDialog> : null}
      {list(auth ? [auth] : [], challenge => challenge.id, challenge => {
        const answer = (accepted: boolean, value = '') => controller.send({ type: 'dialog.answer', id: challenge.id, accepted, value, block: false });
        return <ShellDialog class="http-auth-dialog" aria-label="Sign in to website" onDismiss={() => answer(false)} initialFocus={() => document.getElementById('http-auth-user')}>
          <h2>Sign in to website</h2>
          <p class="http-auth-origin" dir="ltr">{challenge.title}</p>
          {challenge.title.startsWith('http://') ? <p class="http-auth-warning">This connection is not encrypted.</p> : null}
          {challenge.message ? <p class="http-auth-warning" role="alert">{challenge.message}</p> : null}
          {challenge.accounts?.length ? <div class="http-auth-accounts" role="group" aria-label="Saved logins">
            {list(challenge.accounts, item => item.id, item => <Button type="button" variant="ghost" onClick={() => controller.send({ type: 'dialog.auth-fill', id: challenge.id, account: item.id })}>Sign in as {item.username || 'unnamed login'}</Button>)}
          </div> : null}
          <form autocomplete="off" onSubmit={event => {
            event.preventDefault();
            const fields = event.currentTarget.elements;
            const user = fields.namedItem('username') as HTMLInputElement;
            const password = fields.namedItem('password') as HTMLInputElement;
            if (user.value.includes(':')) { user.focus(); return; }
            answer(true, user.value + ':' + password.value);
            password.value = '';
          }}>
            <label>Username<input id="http-auth-user" name="username" autocomplete="off" spellcheck={false} pattern="[^:]*" title="Username cannot contain a colon"/></label>
            <label>Password<input name="password" type="password" autocomplete="off"/></label>
            <div class="http-auth-actions">
              <Button type="button" variant="ghost" onClick={() => answer(false)}>Cancel</Button>
              <Button type="submit">Sign in</Button>
            </div>
          </form>
        </ShellDialog>;
      })}
      {model.windowNameDialog ? <ShellDialog class="window-name-dialog" aria-label={windowInfo?.name ? 'Rename window' : 'Name window'} onDismiss={() => controller.closeWindowNameDialog()} initialFocus={() => document.getElementById('window-name-input')}>
        <h2>{windowInfo?.name ? 'Rename window' : 'Name this window'}</h2>
        <p class="window-name-hint">Used for WM rules (<code>org.derpbird.window.&lt;name&gt;</code>) and <code>--window &lt;name&gt;</code>.</p>
        <form onSubmit={event => { event.preventDefault(); controller.saveWindowName(); }}>
          <input id="window-name-input" name="name" aria-label="Window name" placeholder="e.g. main, left, right" maxLength={32} value={model.windowNameDialog.value} onInput={event => controller.editWindowName(event.currentTarget.value)}/>
          <div class="window-name-actions">
            <Button type="submit">Save</Button>
            {windowInfo?.name ? <Button type="button" variant="ghost" onClick={() => controller.saveWindowName(null)}>Remove name</Button> : null}
            <Button type="button" variant="ghost" onClick={() => controller.closeWindowNameDialog()}>Cancel</Button>
          </div>
        </form>
      </ShellDialog> : null}
      {model.error ? <div class="error" role="alert"><span>{model.error}</span><button type="button" aria-label="Dismiss notification" onClick={controller.dismissError}><X size={15}/></button></div> : null}
    </main>;
  });
}
