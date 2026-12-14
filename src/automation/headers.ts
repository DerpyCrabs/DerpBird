import type { BrowserConnection, BrowserEvent } from './connection';

export type HeaderScope = 'tab' | 'session';

export interface HeaderRule {
  id: string;
  scope: HeaderScope;
  context?: string;
  domains?: string[];
  headers: Record<string, string>;
  syncNavigator: boolean;
}

export interface SetHeadersInput {
  scope?: HeaderScope;
  domains?: string[];
  headers?: Record<string, string>;
  userAgent?: string;
  secChUa?: string;
  syncNavigator?: boolean;
}

export interface ClearHeadersInput {
  id?: string;
  scope?: HeaderScope;
  domains?: string[];
}

export interface BiDiHeader {
  name: string;
  value: { type: 'string' | 'base64'; value: string };
}

const HEADER_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const IPV4_RE = /^\d{1,3}(\.\d{1,3}){3}$/;
const HOST_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export function normalizeDomain(raw: string): string {
  const trimmed = raw.trim().toLowerCase().replace(/\.$/, '');
  if (!trimmed || /[\s/:?#@[\]]/.test(trimmed))
    throw new Error(`Invalid domain ${JSON.stringify(raw)}: pass a hostname such as "example.com" or "*.example.com"`);
  const wildcard = trimmed.startsWith('*.');
  const host = wildcard ? trimmed.slice(2) : trimmed;
  if (!host)
    throw new Error(`Invalid domain ${JSON.stringify(raw)}: pass a hostname such as "example.com" or "*.example.com"`);
  if (IPV4_RE.test(host)) {
    if (wildcard) throw new Error(`Wildcard domain cannot be an IPv4 address: ${JSON.stringify(raw)}`);
    if (host.split('.').some(part => Number(part) > 255))
      throw new Error(`Invalid IPv4 domain ${JSON.stringify(raw)}`);
    return host;
  }
  const labels = host.split('.');
  if (labels.some(label => !HOST_LABEL_RE.test(label)))
    throw new Error(`Invalid domain ${JSON.stringify(raw)}: pass a hostname such as "example.com" or "*.example.com"`);
  return wildcard ? `*.${host}` : host;
}

export function normalizeDomains(domains?: string[]): string[] | undefined {
  if (domains === undefined) return undefined;
  if (!domains.length) throw new Error('domains must not be empty; omit domains to apply to all hosts');
  return [...new Set(domains.map(normalizeDomain))];
}

export function domainMatches(pattern: string, hostname: string): boolean {
  const normalizedHost = hostname.trim().toLowerCase().replace(/\.$/, '');
  if (!normalizedHost) return false;
  if (pattern.startsWith('*.')) {
    const suffix = pattern.slice(1);
    return normalizedHost.endsWith(suffix) && normalizedHost.length > suffix.length;
  }
  if (IPV4_RE.test(pattern)) return normalizedHost === pattern;
  return normalizedHost === pattern || normalizedHost.endsWith(`.${pattern}`);
}

export function normalizeHeaders(input: Pick<SetHeadersInput, 'headers' | 'userAgent' | 'secChUa'>): Record<string, string> {
  const result: Record<string, string> = {};
  const seen = new Map<string, string>();
  const put = (name: string, value: string, duplicateMessage?: string) => {
    const trimmed = name.trim();
    if (!HEADER_NAME_RE.test(trimmed))
      throw new Error(`Invalid HTTP header name: ${JSON.stringify(name)}`);
    if (/[\r\n\0]/.test(value))
      throw new Error(`Invalid HTTP header value for ${JSON.stringify(trimmed)}: control characters CR/LF/NUL are not allowed`);
    const lower = trimmed.toLowerCase();
    const existing = seen.get(lower);
    if (existing) {
      if (duplicateMessage) throw new Error(duplicateMessage);
      delete result[existing];
    }
    seen.set(lower, trimmed);
    result[trimmed] = value;
  };
  for (const [name, value] of Object.entries(input.headers ?? {})) put(name, value);
  if (input.userAgent !== undefined)
    put('User-Agent', input.userAgent, 'Duplicate User-Agent header: pass either userAgent or headers["User-Agent"]');
  if (input.secChUa !== undefined)
    put('Sec-CH-UA', input.secChUa, 'Duplicate Sec-CH-UA header: pass either secChUa or headers["Sec-CH-UA"]');
  if (!Object.keys(result).length)
    throw new Error('Provide at least one header via headers, userAgent, or secChUa');
  return result;
}

export function findHeader(headers: Record<string, string>, targetName: string): string | undefined {
  const lower = targetName.toLowerCase();
  for (const [name, value] of Object.entries(headers)) {
    if (name.toLowerCase() === lower) return value;
  }
  return undefined;
}

export function mergeHeaders(base: Record<string, string>, overrides: Record<string, string>): Record<string, string> {
  const merged: Record<string, string> = { ...base };
  const keysByLower = new Map<string, string>(Object.keys(merged).map(name => [name.toLowerCase(), name]));
  for (const [name, value] of Object.entries(overrides)) {
    const existing = keysByLower.get(name.toLowerCase());
    if (existing) delete merged[existing];
    merged[name] = value;
    keysByLower.set(name.toLowerCase(), name);
  }
  return merged;
}

export function toBiDiHeaders(headers: Record<string, string>): BiDiHeader[] {
  return Object.entries(headers).map(([name, value]) => ({ name, value: { type: 'string', value } }));
}

export function mergeBiDiHeaders(existing: BiDiHeader[], overrides: Record<string, string>): BiDiHeader[] {
  const overrideNames = new Set(Object.keys(overrides).map(name => name.toLowerCase()));
  const kept = existing.filter(header => !overrideNames.has(header.name.toLowerCase()));
  return [...kept, ...toBiDiHeaders(overrides)];
}

export function buildNavigatorPreloadScript(rules: { domains: string[] | null; userAgent: string }[]): string {
  return `() => {
  const rules = ${JSON.stringify(rules)};
  const host = (globalThis.location?.hostname || '').toLowerCase().replace(/\\.$/, '');
  const isIpv4 = /^\\d{1,3}(\\.\\d{1,3}){3}$/;
  const matches = pattern => {
    if (pattern.startsWith('*.')) {
      const suffix = pattern.slice(1);
      return host.endsWith(suffix) && host.length > suffix.length;
    }
    if (isIpv4.test(pattern)) return host === pattern;
    return host === pattern || host.endsWith('.' + pattern);
  };
  let ua = null;
  for (const rule of rules) {
    if (!rule.domains || rule.domains.some(matches)) ua = rule.userAgent;
  }
  if (ua === null) return;
  const define = (target, prop, value) => {
    if (!target) return;
    try { Object.defineProperty(target, prop, { get: () => value, configurable: true }); } catch {}
  };
  const proto = typeof Navigator !== 'undefined' ? Navigator.prototype : (typeof navigator !== 'undefined' ? Object.getPrototypeOf(navigator) : null);
  define(proto, 'userAgent', ua);
  if (ua.startsWith('Mozilla/')) define(proto, 'appVersion', ua.slice('Mozilla/'.length));
}`;
}

function ruleKey(scope: HeaderScope, context: string | undefined, domains: string[] | undefined): string {
  return JSON.stringify([scope, scope === 'tab' ? context ?? '' : '', domains ? [...domains].sort() : null]);
}

function hostnameFromUrl(url: string): string | undefined {
  try { return new URL(url).hostname.toLowerCase(); }
  catch { return undefined; }
}

/**
 * Manages temporary HTTP request header and navigator.userAgent overrides via WebDriver BiDi.
 * - Host-unrestricted rules use network.setExtraHeaders (zero per-request blocking overhead).
 * - Domain-scoped rules use network.addIntercept + network.continueRequest to mutate only matching hosts.
 * - Optional navigator.userAgent sync uses script.addPreloadScript and is removed on clear/close.
 */
export class RequestHeaderManager {
  private rules: HeaderRule[] = [];
  private nextRuleId = 0;
  private activeDefaultExtraHeaders = false;
  private activeExtraHeaderContexts = new Set<string>();
  private interceptByScope = new Map<string, string>(); // key: '__all__' | contextId -> interceptId
  private interceptIdToScope = new Map<string, string>(); // interceptId -> '__all__' | contextId
  private recentlyRemovedIntercepts = new Set<string>();
  private preloadScripts: string[] = [];

  constructor(
    private readonly connection: BrowserConnection,
    private readonly resolveScopeContexts: () => Promise<{ restricted: boolean; contexts: string[] }>,
  ) {}

  list(context?: string): HeaderRule[] {
    return this.rules
      .filter(rule => !context || rule.scope === 'session' || rule.context === context)
      .map(rule => ({ ...rule, ...(rule.domains ? { domains: [...rule.domains] } : {}), headers: { ...rule.headers } }));
  }

  hasSessionRules(): boolean {
    return this.rules.some(rule => rule.scope === 'session');
  }

  async set(input: SetHeadersInput, currentContext?: string): Promise<{ rule: HeaderRule; rules: HeaderRule[] }> {
    const scope: HeaderScope = input.scope ?? 'tab';
    if (scope === 'tab' && !currentContext)
      throw new Error('Select a tab before setting tab-scoped headers');
    const domains = normalizeDomains(input.domains);
    const headers = normalizeHeaders(input);
    const syncNavigator = input.syncNavigator ?? true;
    const key = ruleKey(scope, currentContext, domains);
    const existingIndex = this.rules.findIndex(rule => ruleKey(rule.scope, rule.context, rule.domains) === key);
    const rule: HeaderRule = {
      id: existingIndex >= 0 ? this.rules[existingIndex]!.id : `rule-${++this.nextRuleId}`,
      scope,
      ...(scope === 'tab' ? { context: currentContext } : {}),
      ...(domains ? { domains } : {}),
      headers,
      syncNavigator,
    };
    const previous = this.rules.map(item => ({ ...item, ...(item.domains ? { domains: [...item.domains] } : {}), headers: { ...item.headers } }));
    if (existingIndex >= 0) this.rules[existingIndex] = rule;
    else this.rules.push(rule);
    try {
      await this.sync();
    } catch (error) {
      this.rules = previous;
      await this.sync().catch(() => {});
      throw error;
    }
    return { rule: { ...rule, ...(rule.domains ? { domains: [...rule.domains] } : {}), headers: { ...rule.headers } }, rules: this.list() };
  }

  async clear(input: ClearHeadersInput = {}, currentContext?: string): Promise<{ cleared: number; rules: HeaderRule[] }> {
    const before = this.rules.length;
    if (input.id) {
      const next = this.rules.filter(rule => rule.id !== input.id);
      if (next.length === before) throw new Error(`Unknown header rule: ${input.id}`);
      this.rules = next;
    } else {
      const scope: HeaderScope = input.scope ?? 'tab';
      const domains = normalizeDomains(input.domains);
      if (scope === 'tab' && !currentContext) {
        if (!this.rules.length) return { cleared: 0, rules: [] };
        throw new Error('Select a tab to clear tab-scoped headers, or pass scope="session" to clear all rules');
      }
      const matchesScope = (rule: HeaderRule) =>
        scope === 'session'
          ? (domains ? rule.scope === 'session' : true)
          : (rule.scope === 'tab' && rule.context === currentContext);
      if (!domains) {
        this.rules = this.rules.filter(rule => !matchesScope(rule));
      } else {
        const drop = new Set(domains);
        const updated: HeaderRule[] = [];
        for (const rule of this.rules) {
          if (!matchesScope(rule) || !rule.domains) { updated.push(rule); continue; }
          const remaining = rule.domains.filter(domain => !drop.has(domain));
          if (remaining.length) updated.push({ ...rule, domains: remaining });
        }
        this.rules = updated;
      }
    }
    await this.sync();
    return { cleared: before - this.rules.length, rules: this.list() };
  }

  async clearAll(): Promise<void> {
    this.rules = [];
    await this.sync().catch(() => {});
  }

  private rememberRemovedIntercept(intercept: string) {
    this.recentlyRemovedIntercepts.add(intercept);
    while (this.recentlyRemovedIntercepts.size > 256)
      this.recentlyRemovedIntercepts.delete(this.recentlyRemovedIntercepts.values().next().value!);
  }

  async onContextDestroyed(context: string): Promise<void> {
    const hadRules = this.rules.some(rule => rule.scope === 'tab' && rule.context === context);
    const hadExtra = this.activeExtraHeaderContexts.delete(context);
    const intercept = this.interceptByScope.get(context);
    if (intercept) {
      this.interceptByScope.delete(context);
      this.interceptIdToScope.delete(intercept);
      this.rememberRemovedIntercept(intercept);
      await this.connection.request('network.removeIntercept', { intercept }).catch(() => {});
    }
    if (hadRules) {
      this.rules = this.rules.filter(rule => !(rule.scope === 'tab' && rule.context === context));
      await this.sync().catch(() => {});
    } else if (hadExtra) {
      await this.sync().catch(() => {});
    }
  }

  async onContextsChanged(): Promise<void> {
    if (!this.hasSessionRules()) return;
    await this.sync().catch(() => {});
  }

  handleEvent(event: BrowserEvent): void {
    if (event.method !== 'network.beforeRequestSent' || !event.params?.isBlocked) return;
    const requestId: string | undefined = event.params.request?.request;
    const intercepts: string[] = Array.isArray(event.params.intercepts) ? event.params.intercepts : [];
    if (!requestId || !intercepts.length) return;

    const matchedScopes: string[] = [];
    let matchedRemoved = false;
    for (const id of intercepts) {
      const scope = this.interceptIdToScope.get(id);
      if (scope !== undefined) matchedScopes.push(scope);
      else if (this.recentlyRemovedIntercepts.has(id)) matchedRemoved = true;
    }
    if (!matchedScopes.length && !matchedRemoved) return;

    const url: string = event.params.request?.url ?? '';
    const hostname = hostnameFromUrl(url);
    const tabContexts = new Set<string>();
    if (typeof event.params.context === 'string') tabContexts.add(event.params.context);
    for (const scope of matchedScopes) if (scope !== '__all__') tabContexts.add(scope);

    let overrides: Record<string, string> = {};
    if (hostname) {
      for (const rule of this.rules) {
        if (!rule.domains || !rule.domains.some(pattern => domainMatches(pattern, hostname))) continue;
        if (rule.scope === 'session') overrides = mergeHeaders(overrides, rule.headers);
      }
      for (const rule of this.rules) {
        if (!rule.domains || !rule.domains.some(pattern => domainMatches(pattern, hostname))) continue;
        if (rule.scope === 'tab' && rule.context && tabContexts.has(rule.context))
          overrides = mergeHeaders(overrides, rule.headers);
      }
    }

    if (Object.keys(overrides).length) {
      const existing: BiDiHeader[] = Array.isArray(event.params.request?.headers) ? event.params.request.headers : [];
      const headers = mergeBiDiHeaders(existing, overrides);
      void this.connection.request('network.continueRequest', { request: requestId, headers }).catch(() => {});
    } else {
      void this.connection.request('network.continueRequest', { request: requestId }).catch(() => {});
    }
  }

  async sync(): Promise<void> {
    const { restricted, contexts: allowedContexts } = await this.resolveScopeContexts();
    const allowedSet = new Set(allowedContexts);

    // 1. Synchronize network.setExtraHeaders for non-domain rules.
    const sessionGlobalHeaders = this.rules
      .filter(rule => rule.scope === 'session' && !rule.domains)
      .reduce<Record<string, string>>((acc, rule) => mergeHeaders(acc, rule.headers), {});
    const hasSessionGlobal = Object.keys(sessionGlobalHeaders).length > 0;

    const perContextHeaders = new Map<string, Record<string, string>>();
    if (restricted && hasSessionGlobal) {
      for (const ctx of allowedContexts) perContextHeaders.set(ctx, { ...sessionGlobalHeaders });
    }
    for (const rule of this.rules) {
      if (rule.scope !== 'tab' || !rule.context || rule.domains) continue;
      if (restricted && !allowedSet.has(rule.context)) continue;
      perContextHeaders.set(rule.context, mergeHeaders(perContextHeaders.get(rule.context) ?? {}, rule.headers));
    }

    if (!restricted) {
      if (hasSessionGlobal) {
        await this.connection.request('network.setExtraHeaders', { headers: toBiDiHeaders(sessionGlobalHeaders) });
        this.activeDefaultExtraHeaders = true;
      } else if (this.activeDefaultExtraHeaders) {
        await this.connection.request('network.setExtraHeaders', { headers: [] });
        this.activeDefaultExtraHeaders = false;
      }
    } else if (this.activeDefaultExtraHeaders) {
      await this.connection.request('network.setExtraHeaders', { headers: [] }).catch(() => {});
      this.activeDefaultExtraHeaders = false;
    }

    for (const ctx of [...this.activeExtraHeaderContexts]) {
      if (perContextHeaders.has(ctx)) continue;
      await this.connection.request('network.setExtraHeaders', { contexts: [ctx], headers: [] }).catch(() => {});
      this.activeExtraHeaderContexts.delete(ctx);
    }
    for (const [ctx, headers] of perContextHeaders) {
      await this.connection.request('network.setExtraHeaders', { contexts: [ctx], headers: toBiDiHeaders(headers) });
      this.activeExtraHeaderContexts.add(ctx);
    }

    // 2. Synchronize network.addIntercept for domain-scoped rules.
    const desiredInterceptScopes = new Set<string>();
    const hasSessionDomainRule = this.rules.some(rule => rule.scope === 'session' && !!rule.domains);
    if (hasSessionDomainRule) {
      if (restricted) {
        for (const ctx of allowedContexts) desiredInterceptScopes.add(ctx);
      } else {
        desiredInterceptScopes.add('__all__');
      }
    }
    for (const rule of this.rules) {
      if (rule.scope === 'tab' && rule.context && rule.domains) {
        if (!restricted || allowedSet.has(rule.context)) desiredInterceptScopes.add(rule.context);
      }
    }

    for (const scope of desiredInterceptScopes) {
      if (this.interceptByScope.has(scope)) continue;
      const params: Record<string, unknown> = { phases: ['beforeRequestSent'] };
      if (scope !== '__all__') params.contexts = [scope];
      const { intercept } = await this.connection.request<{ intercept: string }>('network.addIntercept', params);
      this.interceptByScope.set(scope, intercept);
      this.interceptIdToScope.set(intercept, scope);
    }
    for (const [scope, intercept] of [...this.interceptByScope]) {
      if (desiredInterceptScopes.has(scope)) continue;
      this.interceptByScope.delete(scope);
      this.interceptIdToScope.delete(intercept);
      this.rememberRemovedIntercept(intercept);
      await this.connection.request('network.removeIntercept', { intercept }).catch(() => {});
    }

    // 3. Synchronize navigator.userAgent preload scripts.
    // Match HTTP precedence: session non-domain -> tab non-domain -> session domain -> tab domain.
    const toUaEntry = (rule: HeaderRule) => {
      if (!rule.syncNavigator) return undefined;
      const userAgent = findHeader(rule.headers, 'User-Agent');
      return userAgent === undefined ? undefined : { domains: rule.domains ?? null, userAgent };
    };
    const sessionGlobalUa = this.rules.filter(rule => rule.scope === 'session' && !rule.domains).map(toUaEntry).filter(Boolean) as { domains: string[] | null; userAgent: string }[];
    const sessionDomainUa = this.rules.filter(rule => rule.scope === 'session' && !!rule.domains).map(toUaEntry).filter(Boolean) as { domains: string[] | null; userAgent: string }[];
    const sessionUaRules = [...sessionGlobalUa, ...sessionDomainUa];

    const tabUaContexts = new Set<string>();
    if (restricted && sessionUaRules.length) {
      for (const ctx of allowedContexts) tabUaContexts.add(ctx);
    }
    for (const rule of this.rules) {
      if (rule.scope === 'tab' && rule.context && toUaEntry(rule)) {
        if (!restricted || allowedSet.has(rule.context)) tabUaContexts.add(rule.context);
      }
    }

    const nextPreloadScripts: string[] = [];
    if (!restricted && sessionUaRules.length) {
      const { script } = await this.connection.request<{ script: string }>('script.addPreloadScript', {
        functionDeclaration: buildNavigatorPreloadScript(sessionUaRules),
      });
      nextPreloadScripts.push(script);
    }
    for (const ctx of tabUaContexts) {
      const tabGlobalUa = this.rules.filter(rule => rule.scope === 'tab' && rule.context === ctx && !rule.domains).map(toUaEntry).filter(Boolean) as { domains: string[] | null; userAgent: string }[];
      const tabDomainUa = this.rules.filter(rule => rule.scope === 'tab' && rule.context === ctx && !!rule.domains).map(toUaEntry).filter(Boolean) as { domains: string[] | null; userAgent: string }[];
      const ordered = [...sessionGlobalUa, ...tabGlobalUa, ...sessionDomainUa, ...tabDomainUa];
      if (!ordered.length) continue;
      const { script } = await this.connection.request<{ script: string }>('script.addPreloadScript', {
        contexts: [ctx],
        functionDeclaration: buildNavigatorPreloadScript(ordered),
      });
      nextPreloadScripts.push(script);
    }

    const oldScripts = this.preloadScripts;
    this.preloadScripts = nextPreloadScripts;
    for (const script of oldScripts) {
      await this.connection.request('script.removePreloadScript', { script }).catch(() => {});
    }
  }
}
