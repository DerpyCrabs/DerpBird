import { list } from 'effectweb';
import {
  CommandPaletteFooter,
  CommandPaletteHeader,
  CommandPaletteHint,
  CommandPaletteList,
  CommandPaletteOption,
  cx,
  Input,
} from '@derpycrabs/ui';
import { ShellDialog } from './Overlay';
import { Button } from './button';
import X from '@effectweb/lucide/icons/x';
import Search from '@effectweb/lucide/icons/search';
import Globe from '@effectweb/lucide/icons/globe';
import History from '@effectweb/lucide/icons/history';
import Bookmark from '@effectweb/lucide/icons/bookmark';
import type { ChromeLayout, ShellController, ShellModel } from '../browser/controller';
import { paletteItems, paletteFavicon } from '../browser/address-palette';
import { inlineHintFor } from '../browser/address-suggestions';
type Props = { model: ShellModel; controller: ShellController };
const presets = [
  { id: 'classic', title: 'Classic', description: 'Tabs above the address bar.' },
  { id: 'sidebar', title: 'Side tabs', description: 'Vertical tabs, full-width address bar.' },
  { id: 'bottom', title: 'Bottom address', description: 'Tabs on top, address bar below the page.' },
  { id: 'compact', title: 'Compact sidebar', description: 'Tabs and address together on the side.' },
] as const;
export function LayoutSettings({ value, onChange, windowName, clientFrame, onFrameChange }: {
  value: ChromeLayout;
  onChange: (value: ChromeLayout) => void;
  windowName?: string;
  clientFrame?: boolean;
  onFrameChange: (value: boolean) => void;
}) {
  const vertical = value.preset === 'sidebar' || value.preset === 'compact';
  return <section class="layout-settings" aria-label="Browser layout">
    <fieldset class="layout-presets"><legend>Layout</legend><div class="layout-card-grid">{list(presets, preset => preset.id, preset => <label class={`layout-choice ${value.preset === preset.id ? 'selected' : ''}`}>
      <input type="radio" name="browser-layout" value={preset.id} checked={value.preset === preset.id} onChange={() => onChange({ ...value, preset: preset.id })}/>
      <span class={`layout-mini mini-${preset.id}`} aria-hidden="true"><i class="mini-tabs"/><i class="mini-address"/><i class="mini-page"/></span>
      <strong>{preset.title}</strong><span>{preset.description}</span>
    </label>)}</div></fieldset>
    {vertical ? <fieldset class="layout-position"><legend>Tab sidebar</legend><div>{list(['left', 'right'] as const, side => <label><input type="radio" name="tab-side" value={side} checked={value.side === side} onChange={() => onChange({ ...value, side })}/><span>{side === 'left' ? 'Left' : 'Right'}</span></label>)}</div></fieldset> : null}
    {value.preset === 'sidebar' ? <fieldset class="layout-position"><legend>Address bar</legend><div>{list(['top', 'bottom'] as const, address => <label><input type="radio" name="address-position" value={address} checked={value.address === address} onChange={() => onChange({ ...value, address })}/><span>{address === 'top' ? 'Top' : 'Bottom'}</span></label>)}</div></fieldset> : null}
    {windowName !== undefined ? <label class="layout-toggle">
      <span class="layout-toggle-copy"><strong>Client-side decorations (CSD)</strong>
        <small>{windowName ? `Only for “${windowName}”. With side tabs and the address bar on top, drag a toolbar button to move the window.` : 'Choose Menu → Windows → Name this window to enable this setting.'}</small>
      </span>
      <input type="checkbox" name="client-frame" disabled={!windowName} checked={!!clientFrame} onChange={event => onFrameChange(event.currentTarget.checked)}/>
    </label> : null}
    <label class="layout-toggle">
      <span class="layout-toggle-copy"><strong>Auto-hide tab bar and address bar</strong><small>Hide chrome until you hover the window edge or focus the address bar.</small></span>
      <input type="checkbox" name="auto-hide-chrome" checked={value.autoHide === true} onChange={event => onChange({ ...value, ...(event.currentTarget.checked ? { autoHide: true } : { autoHide: false }) })}/>
    </label>
  </section>;
}
export function AddressPalette({ model, controller }: Props) {
  const input = model.addressInput ?? '';
  const items = paletteItems(model);
  const inline = model.addressInline && model.addressInline.typed === input ? model.addressInline : null;
  const inlineHint = !inline && model.addressSelection === 0 ? inlineHintFor(input, items[0]) : null;
  const isPrivate = !!model.browser.tabs.find(tab => tab.id === model.browser.activeTabId)?.private;
  const choose = (index: number, explicit?: boolean) => controller.choosePaletteItem(index, explicit);
  return <ShellDialog restoreFocus={false} class={cx('derp-palette address-palette', !items.length && 'palette-empty')} aria-label="Search or enter address" trigger={() => document.getElementById('compact-location')} initialFocus={() => document.getElementById('palette-location')} onDismiss={() => controller.dismissAddress()}>
    <CommandPaletteHeader
      icon={<Search size={20}/>}
      onSubmit={event => { event.preventDefault(); choose(model.addressSelection); }}
      trailing={<Button type="button" variant="ghost" size="icon" aria-label="Close address palette" onClick={() => controller.dismissAddress()}><X size={16}/></Button>}
    >
      <div class="palette-input-wrap">
        {inline ? <div class="palette-inline-ghost" aria-hidden="true"><span class="inline-mirror">{inline.typed}</span><span class="inline-suffix">{inline.suffix}</span></div>
          : inlineHint ? <div class="palette-inline-ghost" aria-hidden="true"><span class="inline-mirror">{input}</span><span class="inline-hint"> — {inlineHint}</span></div> : null}
        <Input bare id="palette-location" aria-label="Search or enter address" placeholder="Search or enter address" value={input} aria-activedescendant={model.addressSelection >= 0 ? `palette-option-${model.addressSelection}` : undefined} role="combobox" aria-expanded={items.length > 0} aria-controls="palette-results" aria-autocomplete="both" autocomplete="off" spellcheck={false} onFocus={event => event.currentTarget.select()} onInput={event => { event.currentTarget.removeAttribute('aria-activedescendant'); controller.editAddress(event.currentTarget.value); }} onKeyDown={event => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); controller.selectPaletteItem(event.key === 'ArrowDown' ? 1 : -1); }
          else if (event.key === 'Tab' && inline) { event.preventDefault(); controller.acceptInlineCompletion(); }
          else if (event.key === 'ArrowRight' && inline && event.currentTarget.selectionStart === event.currentTarget.value.length && event.currentTarget.selectionEnd === event.currentTarget.value.length) { event.preventDefault(); controller.acceptInlineCompletion(); }
          else if (event.key === 'Delete' && (inline || model.addressSelection === 0) && event.currentTarget.selectionStart === event.currentTarget.value.length && event.currentTarget.selectionEnd === event.currentTarget.value.length) { event.preventDefault(); controller.clearInlineCompletion(); }
        }}/>
      </div>
    </CommandPaletteHeader>
    <CommandPaletteList id="palette-results" style={{height: `${8 + items.length * 46}px`}} role="listbox" aria-label="Suggestions">{list(items, item => item.key, (item, index) => { const favicon = paletteFavicon(item, isPrivate); return <CommandPaletteOption role="option" data-current-query={item.key === 'current-query'} id={`palette-option-${index}`} data-index={index} selected={model.addressSelection === index} onClick={() => choose(index, true)}><span class="suggestion-icon" aria-hidden="true">{favicon ? <img class="suggestion-favicon" src={favicon} alt="" referrerpolicy="no-referrer" onLoad={e => { e.currentTarget.dataset.loaded = 'true'; }} onError={e => { delete e.currentTarget.dataset.loaded; }}/> : null}{item.source === 'history' ? <History size={17}/> : item.source === 'bookmark' ? <Bookmark size={17}/> : item.source === 'search' ? <Search size={17}/> : <Globe size={17}/>}</span><span class="suggestion-copy"><strong>{item.title}</strong><small>{item.detail}</small></span><span class="palette-action">Open ↵</span></CommandPaletteOption>; })}</CommandPaletteList>
    <CommandPaletteFooter>
      <CommandPaletteHint keys="↑ ↓" label="Navigate"/>
      {inline ? <CommandPaletteHint keys="Tab" label="Complete"/> : null}
      <CommandPaletteHint keys="Enter" label="Open"/>
      <CommandPaletteHint keys="Esc" label="Close"/>
    </CommandPaletteFooter>
  </ShellDialog>;
}
