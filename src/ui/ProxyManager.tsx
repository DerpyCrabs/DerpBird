import { focusShellElement } from '../browser/shell-interaction';
import { SwitchTrack } from '@derpycrabs/ui';
import { ShellMenu } from './Overlay';
import { Effect } from 'effect';
import { list, mount, modelOwner, view } from 'effectweb';
import Network from '@effectweb/lucide/icons/network';
import Globe from '@effectweb/lucide/icons/globe';
import Monitor from '@effectweb/lucide/icons/monitor';
import Check from '@effectweb/lucide/icons/check';
import Plus from '@effectweb/lucide/icons/plus';
import ChevronRight from '@effectweb/lucide/icons/chevron-right';
import AlertTriangle from '@effectweb/lucide/icons/triangle-alert';
import { setDomainProxy, type ProxySite, proxyProfiles, type ProxyOptions, type ProxyPort, type ProxyProfile, type ProxySnapshot } from '../browser/proxy-protocol';

interface Model {
  site: ProxySite | null;
  failuresOpen: boolean;
  undo: ProxySnapshot | null;
  lastProxy: string;
  snapshot: ProxySnapshot | null;
  options: ProxyOptions;
  active: string;
  busy: boolean;
  error: string;
  message: string;
}

export function openProxyManager(host: HTMLElement, port: ProxyPort, onClosed: () => void, currentURL = '', onReload?: () => void) {
  let state: Model = { site: null, failuresOpen: false, undo: null, lastProxy: '', snapshot: null, options: { schemaVersion: 2 }, active: 'system', busy: false, error: '', message: '' };
  const owner = modelOwner(state);
  const siteScoped = !!port.site && /^https?:/.test(currentURL);
  let disposed = false;
  const patch = (change: Partial<Model>) => {
    if (disposed) return;
    state = { ...state, ...change };
    owner.patch(change);
  };
  const run = (work: () => Promise<void>) => {
    if (state.busy || disposed) return;
    patch({ busy: true, error: '', message: '' });
    owner.run(['proxy'], Effect.tryPromise({ try: async () => { try { await work(); } finally { patch({ busy: false }); } }, catch: error => error })
      .pipe(Effect.catch(error => Effect.sync(() => patch({ error: error instanceof Error ? error.message : String(error) })))), 'queue');
  };
  const accept = (snapshot: ProxySnapshot) => patch({ snapshot, options: structuredClone(snapshot.options), active: snapshot.active });
  const close = () => { if (state.busy) return; dispose(); onClosed(); };
  const color = (profile?: ProxyProfile) => profile?.color && /^#[0-9a-f]{3,8}$/i.test(profile.color) ? profile.color : '#9cbaad';
  const focusFirst = () => window.requestAnimationFrame(() => {
    if (!disposed) focusShellElement(host.querySelector<HTMLElement>('[aria-pressed="true"]') ?? host.querySelector<HTMLElement>('.proxy-profile-option'));
  });
  const refreshSite = async () => {
    if (port.site && /^https?:/.test(currentURL)) {
      const site = await port.site(currentURL);
      patch({ site, ...(site.proxied && site.profile !== 'system' ? { lastProxy: site.profile } : {}) });
    }
  };
  const routeHost = (targetHost: string, target: string) => run(async () => {
    const previous = state.snapshot!;
    accept(await port.replace(setDomainProxy(previous, targetHost, target), currentURL));
    await refreshSite();
    patch({ undo: previous, message: target === 'direct' ? 'Proxy disabled' : 'Proxy enabled' });
    onReload?.();
  });
  const undoSite = () => run(async () => {
    if (!state.undo) return;
    accept(await port.replace({ ...state.undo, revision: state.snapshot!.revision }, currentURL));
    await refreshSite();
    patch({ undo: null, message: '' });
    onReload?.();
  });
  const choose = (active: string) => run(async () => {
    if (siteScoped && !state.site) throw new Error('Could not determine proxy routing for this page. Reopen the switcher to retry.');
    if (state.site) {
      await port.replace(setDomainProxy(state.snapshot!, state.site.host, active), currentURL);
      onReload?.();
    } else if (active !== state.snapshot!.active) {
      await port.replace({ ...state.snapshot!, active });
      onReload?.();
    }
    dispose(); onClosed();
  });
  const anchor = host.ownerDocument.querySelector('[aria-label="Proxy switcher"]')?.getBoundingClientRect();
  const popupTop = (anchor?.bottom ?? 36) + 6;
  const render = view<Model>(m => {
    const profiles = proxyProfiles(m.options), active = m.site?.profile ?? m.active, target = m.lastProxy || profiles.find(p => p.profileType === 'FixedProfile')?.name;
    return <ShellMenu onDismiss={close} trigger={() => document.querySelector('button[aria-label="Proxy switcher"]')} class="style-manager proxy-popup" style={{ maxHeight: `calc(100vh - ${popupTop + 8}px)` }} aria-label="Proxy profiles">
      <div class="proxy-popup-heading"><strong>Proxy</strong>{m.busy ? <span>{m.snapshot ? 'Switching…' : 'Loading…'}</span> : null}</div>
      <div class="proxy-profile-list">
        <button type="button" role="menuitemradio" class="proxy-profile-option" aria-pressed={active === 'direct'} disabled={m.busy || !m.snapshot || (siteScoped && !m.site)} onClick={() => choose('direct')}><Globe size={17}/><span><strong>Direct connection</strong></span>{active === 'direct' ? <Check size={16}/> : null}</button>
        <button type="button" role="menuitemradio" class="proxy-profile-option" aria-pressed={active === 'system'} disabled={m.busy || !m.snapshot || (siteScoped && !m.site)} onClick={() => choose('system')}><Monitor size={17}/><span><strong>System proxy</strong></span>{active === 'system' ? <Check size={16}/> : null}</button>
        {list(profiles, p => p.name, p => <button type="button" role="menuitemradio" class="proxy-profile-option" title={p.name} aria-pressed={active === p.name} disabled={m.busy || (siteScoped && !m.site)} onClick={() => choose(p.name)}><span class="proxy-color" style={{ backgroundColor: color(p) }}/><span><strong>{p.name}</strong></span>{active === p.name ? <Check size={16}/> : null}</button>)}
      </div>
      {m.site ? <div class="proxy-site-actions">
        <div class="proxy-popup-divider"/>
        <button type="button" id="site-proxy-toggle" role="menuitemcheckbox" aria-checked={m.site.proxied} class="proxy-profile-option" disabled={m.busy || (!m.site.proxied && !target)} title={target ? 'Change proxy routing only for this domain' : 'Configure a proxy profile to enable domain routing'} onClick={() => routeHost(m.site!.host, m.site!.proxied ? 'direct' : target!)}><Network size={17}/><span><strong>Proxy this domain</strong></span><SwitchTrack checked={m.site.proxied}/></button>
        <button type="button" id="site-proxy-failures" role="menuitem" aria-expanded={m.failuresOpen} class="proxy-profile-option" onClick={() => patch({ failuresOpen: !m.failuresOpen })}><AlertTriangle size={17}/><span><strong>Failed requests</strong></span><span class="site-proxy-count">{m.site.failures.reduce((n, f) => n + f.count, 0)}</span><ChevronRight size={13}/></button>
        {m.failuresOpen ? <div class="site-proxy-requests">{m.site.failures.length ? list(m.site.failures, f => f.host, f => <div class="site-proxy-request"><span title={f.error}>{f.host}</span><small>{f.count}</small><button type="button" data-host={f.host} disabled={m.busy || (!f.proxied && !target)} aria-label={`${f.proxied ? 'Remove proxy rule for' : 'Proxy'} ${f.host}`} title={`${f.error}. ${f.proxied ? 'Using proxy. Disable for this host' : 'Use proxy and reload'}`} onClick={() => routeHost(f.host, f.proxied ? 'direct' : target!)}>{f.proxied ? <Check size={15}/> : <Plus size={15}/>}</button></div>) : <div class="site-proxy-empty">No failed requests</div>}</div> : null}
        {m.undo ? <div class="site-proxy-notice" role="status"><span>{m.message}</span><button type="button" id="site-proxy-undo" disabled={m.busy} onClick={undoSite}>Undo</button></div> : null}
      </div> : null}
      {m.error ? <p role="alert">{m.error}</p> : null}
    </ShellMenu>;
  });
  const mounted = mount(host, render, owner.source);
  const dispose = () => { if (disposed) return; disposed = true; mounted.dispose(); void Effect.runPromise(owner.close()); };
  run(async () => { accept(await port.get()); await refreshSite(); focusFirst(); });
  return { dispose, toggle: () => close() };
}
