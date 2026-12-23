#!/usr/bin/env python3
"""Check persistence in a fresh profile without touching the desktop browser."""
import json
import re
import runpy
import sqlite3
import time
from contextlib import closing

from build_config import ROOT
from desktop_perf_harness import wait_for

golden = runpy.run_path(str(ROOT / 'scripts/capture-rune-golden.py'))


def check_window_icon(trace, surface):
    # Named windows cannot rely on their app_id matching derpbird.desktop.
    if '"xdg_toplevel_icon_manager_v1"' not in trace:
        return
    before_map, attach, _ = trace.partition(surface + '.attach(')
    assert attach, 'missing initial buffer'
    top = re.search(r'get_toplevel\(new id (xdg_toplevel#\d+)\)', before_map)
    icon = re.search(r'(xdg_toplevel_icon_v1#\d+)\.set_name\("derpbird"\)', before_map)
    assert top and icon, 'missing DerpBird toplevel icon'
    assert f'.set_icon({top[1]}, {icon[1]})' in before_map[icon.end():], 'icon not assigned before mapping'


def check_initial_maximize(session):
    # Sway tiles the test window regardless of the maximize request. Check the
    # requests that actually precede the initial (bufferless) Wayland commit.
    trace = (session.out / 'restart.log').read_text(errors='replace')
    root = re.search(r'get_xdg_surface\(new id xdg_surface#\d+, (wl_surface#\d+)\)', trace)
    assert root, 'missing xdg_surface'
    initial, commit, _ = trace[root.end():].partition(root[1] + '.commit()')
    assert commit, 'missing initial commit'
    assert '.set_app_id("org.derpbird.window.test-window")' in initial, initial
    assert '.set_maximized()' in initial, initial
    check_window_icon(trace, root[1])


def check(session):
    def tabs():
        return session.snap()['tabs']

    session.cmd(type='window.rename', name='Test Window')
    session.cmd(type='window.set-primary', value=True)
    session.cmd(type='window.client-frame', value=True)
    assert session.snap()['windowInfo']['clientFrame']
    session.cmd(type='window.client-frame', value=False)
    notes = tabs()[0]['id']
    session.cmd(type='tab.pin', tabId=notes, value=True)
    session.cmd(type='tab.create', url=session.base_url + '/Docs', private=False)
    docs = wait_for(lambda: next((t['id'] for t in tabs() if t['title'] == 'Docs'), None))
    session.cmd(type='tab.new-child', tabId=docs)
    child = session.snap()['activeTabId']
    session.cmd(type='tab.navigate', tabId=child, url=session.base_url + '/ChildA')
    wait_for(lambda: any(t['title'] == 'ChildA' for t in tabs()))
    session.cmd(type='tab.activate', tabId=docs)
    original = session.win_id()
    context = next(t['context'] for t in tabs() if t['id'] == docs)
    session.conn.evaluate(context, 'window.detachedMarker = 42')
    session.cmd(type='tab.move-to-window', tabId=docs)
    detached = wait_for(lambda: next((w for w in session.windows() if w['windowId'] != original), None))
    assert [t['id'] for t in tabs()] == [notes]
    assert [t['id'] for t in detached['tabs']] == [docs, child]
    assert detached['tabs'][1]['parentId'] == docs
    assert session.conn.evaluate(context, 'window.detachedMarker') == 42
    session.shot('detached', .7)
    session.conn.request('derpbird.request', windowId=detached['windowId'],
                         payload=dict(type='command', command=dict(type='tab.move-to-window',
                                                                  tabId=docs, targetWindowId=original)))
    wait_for(lambda: len(session.windows()) == 1)
    assert session.conn.evaluate(context, 'window.detachedMarker') == 42
    assert [t['id'] for t in tabs()] == [notes, docs, child]
    session.cmd(type='shell.set-chrome-layout', scope='window',
                layout={'preset': 'sidebar', 'side': 'right', 'address': 'top'})
    session.cmd(type='workspace.create', name='Work', icon='code', color='blue')
    session.cmd(type='workspace.switch', id='default')
    session.shot('before')
    session.cmd(type='window.close')
    assert session.browser.wait(timeout=10) == 0
    assert not list(session.runtime.glob('derpbird-automation-*.sock'))
    session.conn.close()
    session.conn = None
    database = session.profile / 'data/Sessions.db'
    assert database.is_file()
    with closing(sqlite3.connect(database)) as db:
        updated = db.execute('UPDATE Sessions SET x=0, y=0, width=880, height=610, maximized=1 '
                             'WHERE id=(SELECT session_id FROM DerpBirdWindows WHERE name=?)', ('test-window',))
        assert updated.rowcount == 1
        db.commit()
    session.env['WAYLAND_DEBUG'] = 'client'
    try:
        session.launch_browser('restart.log')
    finally:
        del session.env['WAYLAND_DEBUG']
    check_initial_maximize(session)
    wait_for(lambda: [t['title'] for t in tabs()] == ['Notes', 'Docs', 'ChildA'], 6)
    state = session.snap()
    assert state['windowInfo']['name'] == 'test-window'
    assert state['windowInfo']['isPrimary']
    assert state['windowInfo']['hasLayoutOverrides']
    assert state['preferences']['chromeLayout']['side'] == 'right'
    assert [entry['name'] for entry in state['workspaces']['items']] == ['Default', 'Work']
    restored = tabs()
    assert restored[0]['pinned'] and restored[1]['active']
    assert not restored[0]['discarded'] and not restored[1]['discarded']
    assert restored[2]['discarded'] and not restored[2]['loading']
    assert restored[2]['parentId'] == restored[1]['id']
    session.shot('after')
    session.cmd(type='tab.close', tabId=restored[2]['id'])
    wait_for(lambda: len(tabs()) == 2, 4)
    session.cmd(type='tab.reopen')
    wait_for(lambda: any(t['title'] == 'ChildA' and t['active'] for t in tabs()), 5)
    ids = {tab['title']: tab['id'] for tab in tabs()}
    session.cmd(type='tab.pin', tabId=ids['Notes'], value=False)
    session.cmd(type='tab.split', tabId=ids['Notes'], targetId=ids['ChildA'], edge='right')
    session.cmd(type='split.resize', tabId=ids['Notes'], ratio=.35)
    assert [t['title'] for t in tabs()] == ['ChildA', 'Notes', 'Docs']
    assert all('parentId' not in t for t in tabs())
    session.cmd(type='window.new', url=session.base_url + '/Release', private=False)
    session.cmd(type='window.new', url=session.base_url + '/Private', private=True)
    windows = wait_for(lambda: session.windows() if len(session.windows()) == 3 else None, 5)
    assert sum(w['private'] for w in windows) == 1
    wait_for(lambda: any(t['title'] == 'Release' for w in session.windows() for t in w['tabs']), 5)
    assert len(session.snap()['windowInfo']['open']) == 2
    private = next(w for w in windows if w['private'])
    assert not private['windowInfo']['canName']
    assert len(private['windowInfo']['open']) == 1
    assert not private['windowInfo']['closedNamed']
    session.shot('multiple')
    # A process-wide quit should save both regular windows without the private one.
    session.browser.terminate()
    assert session.browser.wait(timeout=10) == 0
    session.conn.close()
    session.conn = None
    # Recreate the legacy QSettings representation in this disposable profile.
    prefs = session.profile / 'config/DerpBirdChrome.json'
    stored = json.loads(prefs.read_text())
    lines = ['[workspaces]']
    for key, entries in stored['workspaces'].items():
        raw = json.dumps(entries, separators=(',', ':')).replace('"', chr(92) + '"')
        lines.append(f'{key}="@ByteArray({raw})"')
    lines.append('[workspaceTabs]')
    lines += [f'{key}={value}' for key, value in stored['workspaceTabs'].items()]
    lines.append('[splits]')
    for key, pair in stored['splits'].items():
        lines.append(f"{key}={pair['second']}, horizontal, {pair['ratio']}")
    assert stored['splits'] and stored['workspaces']
    prefs.with_suffix('.ini').write_text('\n'.join(lines))
    prefs.rename(prefs.with_suffix('.before-migration'))
    session.launch_browser('restore-multiple.log')
    wait_for(lambda: len(session.windows()) == 2, 6)
    def restored_windows():
        return sorted(sorted(tab['title'] for tab in win['tabs'] if tab['url'].startswith(session.base_url))
                      for win in session.windows())
    wait_for(lambda: restored_windows() == [['ChildA', 'Docs', 'Notes'], ['Release']], 6)
    assert not any(w['private'] for w in session.windows())
    session.shot('restored-multiple')
    primary = next(w for w in session.windows() if w['windowInfo']['isPrimary'])
    assert [w['name'] for w in primary['workspaces']['items']] == ['Default', 'Work']
    assert len(primary['splits']) == 1
    split = primary['splits'][0]
    assert split['axis'] == 'horizontal' and split['ratio'] == .35
    assert split['firstTabId'] == primary['tabs'][0]['id']
    assert split['secondTabId'] == primary['tabs'][1]['id']
    session.conn.request('derpbird.request', windowId=primary['windowId'],
                         payload={'type': 'command', 'command': {'type': 'window.close'}})
    wait_for(lambda: len(session.windows()) == 1, 5)
    closed = session.snap()['windowInfo']['closedNamed']
    assert len(closed) == 1 and closed[0]['name'] == 'test-window'
    session.cmd(type='window.reopen', windowId=closed[0]['id'])
    wait_for(lambda: restored_windows() == [['ChildA', 'Docs', 'Notes'], ['Release']], 6)
    assert not session.snap()['windowInfo']['closedNamed']
    primary = next(w for w in session.windows() if w['windowInfo']['isPrimary'])
    assert len(primary['splits']) == 1
    session.conn.request('derpbird.request', windowId=primary['windowId'],
                         payload={'type': 'command', 'command': {'type': 'tab.close', 'tabId': primary['splits'][0]['secondTabId']}})
    primary = next(w for w in session.windows() if w['windowInfo']['isPrimary'])
    assert not primary['splits'] and primary['tabs'][0]['active']
    session.browser.terminate()
    assert session.browser.wait(timeout=10) == 0
    session.conn.close()
    session.conn = None
    assert prefs.exists()
    session.launch_browser('restore-named.log', '--window', 'test-window')
    assert len(session.windows()) == 1
    assert session.snap()['windowInfo']['name'] == 'test-window'
    wait_for(lambda: sorted(t['title'] for t in tabs()) == ['ChildA', 'Docs'], 5)

    # A named launch leaves the other window pending. Restore both before
    # removing the display, including tabs in inactive workspaces.
    session.browser.terminate()
    assert session.browser.wait(timeout=10) == 0
    session.conn.close()
    session.conn = None
    session.launch_browser('restore-before-disconnect.log')
    wait_for(lambda: restored_windows() == [['ChildA', 'Docs'], ['Release']], 6)
    visible = sorted(sorted(t['url'] for t in w['tabs']) for w in session.windows())
    # Lose Wayland without signalling the browser. Its single-instance
    # endpoint must not accept launches for windows on the dead display.
    session.compositor.terminate()
    session.compositor.wait(timeout=5)
    assert session.browser.wait(timeout=5) == 0
    assert not list(session.runtime.glob('derpbird-automation-*.sock'))
    with closing(sqlite3.connect(database)) as db:
        assert db.execute('SELECT clean_exit FROM SessionLifecycle').fetchone() == (1,)
        saved = {}
        for key, url in db.execute('SELECT s.id,t.active_url FROM Sessions s JOIN SessionTabs t ON t.session_id=s.id '
                                   'WHERE s.kind=0 ORDER BY t.active_url'):
            saved.setdefault(key, []).append(url)
        assert sorted(saved.values()) == visible, saved
    print('Rune session checks passed')


if __name__ == '__main__':
    browser = golden['test_browser'](__doc__)
    server = golden['GoldenFixtureServer']()
    out = ROOT / 'artifacts' / ('rune-restore-' + time.strftime('%Y%m%d-%H%M%S'))
    try:
        with golden['GoldenSession'](out, browser, server.start(), 'rune', restore=True) as session:
            check(session)
    finally:
        server.stop()
