import { describe, expect, test } from 'bun:test';
import type { BrowserConnection, BrowserEvent } from '../src/automation/connection';
import {
  RequestHeaderManager,
  buildNavigatorPreloadScript,
  domainMatches,
  mergeBiDiHeaders,
  normalizeDomain,
  normalizeHeaders,
} from '../src/automation/headers';

class MockConnection implements BrowserConnection {
  calls: { method: string; params?: Record<string, unknown> }[] = [];
  private listeners = new Set<(event: BrowserEvent) => void>();
  private nextIntercept = 0;
  private nextScript = 0;
  async request<T = any>(method: string, params?: Record<string, unknown>): Promise<T> {
    this.calls.push({ method, params });
    if (method === 'network.addIntercept') return { intercept: `ic-${++this.nextIntercept}` } as T;
    if (method === 'script.addPreloadScript') return { script: `ps-${++this.nextScript}` } as T;
    return {} as T;
  }
  subscribe(listener: (event: BrowserEvent) => void) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }
  emit(event: BrowserEvent) { for (const listener of this.listeners) listener(event); }
  close() { this.listeners.clear(); }
}

describe('automation headers normalization', () => {
  test('normalizes and matches domains', () => {
    expect(normalizeDomain(' Example.COM. ')).toBe('example.com');
    expect(normalizeDomain('*.Example.Com')).toBe('*.example.com');
    expect(normalizeDomain('127.0.0.1')).toBe('127.0.0.1');
    expect(normalizeDomain('localhost')).toBe('localhost');

    expect(domainMatches('example.com', 'example.com')).toBe(true);
    expect(domainMatches('example.com', 'www.example.com')).toBe(true);
    expect(domainMatches('example.com', 'notexample.com')).toBe(false);
    expect(domainMatches('*.example.com', 'api.example.com')).toBe(true);
    expect(domainMatches('*.example.com', 'example.com')).toBe(false);
    expect(domainMatches('127.0.0.1', '127.0.0.1')).toBe(true);
    expect(domainMatches('127.0.0.1', 'a.127.0.0.1')).toBe(false);

    for (const invalid of ['', 'https://example.com', 'example.com/path', 'example.com:8080', '*.127.0.0.1', 'bad host', '999.1.1.1']) {
      expect(() => normalizeDomain(invalid)).toThrow();
    }
  });

  test('validates headers and shorthands', () => {
    expect(normalizeHeaders({ userAgent: 'Chrome/159', secChUa: '"Chromium";v="159"', headers: { 'X-Test': '1' } }))
      .toEqual({ 'X-Test': '1', 'User-Agent': 'Chrome/159', 'Sec-CH-UA': '"Chromium";v="159"' });
    expect(() => normalizeHeaders({})).toThrow();
    expect(() => normalizeHeaders({ userAgent: 'A', headers: { 'user-agent': 'B' } })).toThrow(/Duplicate User-Agent/);
    expect(() => normalizeHeaders({ secChUa: 'A', headers: { 'sec-ch-ua': 'B' } })).toThrow(/Duplicate Sec-CH-UA/);
    expect(() => normalizeHeaders({ headers: { 'Bad Header': '1' } })).toThrow(/Invalid HTTP header name/);
    expect(() => normalizeHeaders({ headers: { 'X-Test': 'a\r\nb' } })).toThrow(/control characters/);
  });

  test('merges BiDi headers case-insensitively', () => {
    const merged = mergeBiDiHeaders(
      [
        { name: 'Accept', value: { type: 'string', value: 'text/html' } },
        { name: 'user-agent', value: { type: 'string', value: 'Old' } },
        { name: 'Sec-CH-UA', value: { type: 'string', value: 'OldCH' } },
      ],
      { 'User-Agent': 'New', 'X-Extra': 'yes' },
    );
    expect(merged).toEqual([
      { name: 'Accept', value: { type: 'string', value: 'text/html' } },
      { name: 'Sec-CH-UA', value: { type: 'string', value: 'OldCH' } },
      { name: 'User-Agent', value: { type: 'string', value: 'New' } },
      { name: 'X-Extra', value: { type: 'string', value: 'yes' } },
    ]);
  });
});

describe('RequestHeaderManager', () => {
  test('uses network.setExtraHeaders and preload scripts for tab-scoped rules without domains', async () => {
    const conn = new MockConnection();
    const manager = new RequestHeaderManager(conn, async () => ({ restricted: false, contexts: [] }));

    const { rule } = await manager.set({ userAgent: 'Mozilla/5.0 Chrome/159.0.0.0', secChUa: '"Chromium";v="159"' }, 'tab-1');
    expect(rule.id).toBe('rule-1');
    expect(conn.calls).toEqual([
      {
        method: 'network.setExtraHeaders',
        params: {
          contexts: ['tab-1'],
          headers: [
            { name: 'User-Agent', value: { type: 'string', value: 'Mozilla/5.0 Chrome/159.0.0.0' } },
            { name: 'Sec-CH-UA', value: { type: 'string', value: '"Chromium";v="159"' } },
          ],
        },
      },
      {
        method: 'script.addPreloadScript',
        params: {
          contexts: ['tab-1'],
          functionDeclaration: buildNavigatorPreloadScript([{ domains: null, userAgent: 'Mozilla/5.0 Chrome/159.0.0.0' }]),
        },
      },
    ]);

    conn.calls.length = 0;
    await manager.clear({}, 'tab-1');
    expect(conn.calls).toEqual([
      { method: 'network.setExtraHeaders', params: { contexts: ['tab-1'], headers: [] } },
      { method: 'script.removePreloadScript', params: { script: 'ps-1' } },
    ]);
  });

  test('intercepts and mutates only matching domains including child frames', async () => {
    const conn = new MockConnection();
    const manager = new RequestHeaderManager(conn, async () => ({ restricted: false, contexts: [] }));
    conn.subscribe(event => manager.handleEvent(event));

    await manager.set({
      domains: ['example.com'],
      userAgent: 'Mozilla/5.0 Custom/1.0',
      secChUa: '"Custom";v="1"',
      syncNavigator: false,
    }, 'tab-1');
    expect(conn.calls).toEqual([
      { method: 'network.addIntercept', params: { phases: ['beforeRequestSent'], contexts: ['tab-1'] } },
    ]);

    conn.calls.length = 0;
    // Matching subdomain from a child iframe inside tab-1.
    conn.emit({
      method: 'network.beforeRequestSent',
      params: {
        context: 'frame-99',
        isBlocked: true,
        intercepts: ['ic-1'],
        request: {
          request: 'req-1',
          url: 'https://api.example.com/data',
          headers: [
            { name: 'Accept', value: { type: 'string', value: '*/*' } },
            { name: 'User-Agent', value: { type: 'string', value: 'Ladybird' } },
          ],
        },
      },
    });
    // Non-matching host in the same tab passes through untouched.
    conn.emit({
      method: 'network.beforeRequestSent',
      params: {
        context: 'tab-1',
        isBlocked: true,
        intercepts: ['ic-1'],
        request: {
          request: 'req-2',
          url: 'https://other.test/page',
          headers: [{ name: 'User-Agent', value: { type: 'string', value: 'Ladybird' } }],
        },
      },
    });
    expect(conn.calls).toEqual([
      {
        method: 'network.continueRequest',
        params: {
          request: 'req-1',
          headers: [
            { name: 'Accept', value: { type: 'string', value: '*/*' } },
            { name: 'User-Agent', value: { type: 'string', value: 'Mozilla/5.0 Custom/1.0' } },
            { name: 'Sec-CH-UA', value: { type: 'string', value: '"Custom";v="1"' } },
          ],
        },
      },
      { method: 'network.continueRequest', params: { request: 'req-2' } },
    ]);

    // Clearing removes the intercept, and any in-flight event for that removed intercept still continues.
    conn.calls.length = 0;
    await manager.clear({ domains: ['example.com'] }, 'tab-1');
    expect(conn.calls).toEqual([{ method: 'network.removeIntercept', params: { intercept: 'ic-1' } }]);

    conn.calls.length = 0;
    conn.emit({
      method: 'network.beforeRequestSent',
      params: {
        context: 'tab-1',
        isBlocked: true,
        intercepts: ['ic-1'],
        request: { request: 'req-late', url: 'https://example.com/late', headers: [] },
      },
    });
    expect(conn.calls).toEqual([{ method: 'network.continueRequest', params: { request: 'req-late' } }]);
  });

  test('restricts session-scoped rules to owned-window contexts when restricted', async () => {
    const conn = new MockConnection();
    const contexts = ['own-1', 'own-2'];
    const manager = new RequestHeaderManager(conn, async () => ({ restricted: true, contexts }));

    await manager.set({ scope: 'session', headers: { 'X-Agent': '1' }, syncNavigator: false });
    expect(conn.calls).toEqual([
      { method: 'network.setExtraHeaders', params: { contexts: ['own-1'], headers: [{ name: 'X-Agent', value: { type: 'string', value: '1' } }] } },
      { method: 'network.setExtraHeaders', params: { contexts: ['own-2'], headers: [{ name: 'X-Agent', value: { type: 'string', value: '1' } }] } },
    ]);

    conn.calls.length = 0;
    await manager.set({ scope: 'session', domains: ['local.test'], headers: { 'X-Domain': '1' }, syncNavigator: false });
    expect(conn.calls.filter(c => c.method === 'network.addIntercept')).toEqual([
      { method: 'network.addIntercept', params: { phases: ['beforeRequestSent'], contexts: ['own-1'] } },
      { method: 'network.addIntercept', params: { phases: ['beforeRequestSent'], contexts: ['own-2'] } },
    ]);

    conn.calls.length = 0;
    await manager.clearAll();
    expect(conn.calls.filter(c => c.method === 'network.removeIntercept')).toHaveLength(2);
    expect(conn.calls.filter(c => c.method === 'network.setExtraHeaders')).toEqual([
      { method: 'network.setExtraHeaders', params: { contexts: ['own-1'], headers: [] } },
      { method: 'network.setExtraHeaders', params: { contexts: ['own-2'], headers: [] } },
    ]);
  });

  test('drops partial domains and cleans up destroyed tabs', async () => {
    const conn = new MockConnection();
    const manager = new RequestHeaderManager(conn, async () => ({ restricted: false, contexts: [] }));

    await manager.set({ domains: ['a.test', 'b.test'], headers: { 'X-AB': '1' }, syncNavigator: false }, 'tab-1');
    await manager.clear({ domains: ['a.test'] }, 'tab-1');
    expect(manager.list('tab-1')).toHaveLength(1);
    expect(manager.list('tab-1')[0]!.domains).toEqual(['b.test']);

    conn.calls.length = 0;
    await manager.onContextDestroyed('tab-1');
    expect(manager.list()).toHaveLength(0);
    expect(conn.calls).toEqual([{ method: 'network.removeIntercept', params: { intercept: 'ic-1' } }]);
  });
});
