#!/usr/bin/env python3
"""Check real Hub renderer eviction and session restore in a private Sway compositor."""
import argparse
import json
from pathlib import Path
import runpy
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from build_config import ROOT, engine_build
from desktop_perf_harness import wait_for

golden = runpy.run_path(str(ROOT / 'scripts/capture-rune-golden.py'))


class Session(golden['GoldenSession']):
    def launch_browser(self, log, *urls):
        path = self.profile / 'config/Settings.json'
        settings = json.loads(path.read_text())
        settings['tabs'] = {'discardHiddenTabsAfterMinutes': 1}
        path.write_text(json.dumps(settings))
        super().launch_browser(log, *urls)


class Fixture(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path == '/favicon.ico':
            self.send_error(404)
            return
        title = 'Long page' if self.path == '/long' else 'Before'
        body = f'<!doctype html><title>{title}</title><style>body{{height:5000px;background:#234;color:white}}</style><h1>{title}</h1>'.encode()
        self.send_response(200)
        self.send_header('Content-Type', 'text/html')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_):
        pass


def check(session, url, inactivity):
    def tabs():
        return session.snap()['tabs']

    def by_id(tab_id):
        return next(t for t in tabs() if t['id'] == tab_id)

    def loaded(name):
        return wait_for(lambda: next((t for t in tabs() if t['title'] == name and not t['loading']
                                     and not t['discarded'] and t.get('context')), None))

    def contexts():
        return [t['context'] for t in session.conn.request('browsingContext.getTree')['contexts']]

    def protected(tab_id):
        try:
            session.cmd(type='tab.unload', tabId=tab_id)
        except RuntimeError as err:
            assert 'stay loaded' in str(err), err
        else:
            raise AssertionError('Protected tab accepted unload')
        assert not by_id(tab_id)['discarded']

    notes = tabs()[0]['id']
    protected(notes)
    session.cmd(type='tab.create', url=url + '/before')
    tab = loaded('Before')['id']
    session.cmd(type='tab.navigate', tabId=tab, url=url + '/long')
    old = loaded('Long page')['context']
    assert session.conn.evaluate(old, '''(() => {
        sessionStorage.setItem("sample", "kept");
        window.ephemeral = 1;
        scrollTo(0, 900);
        return true;
    })()''')
    wait_for(lambda: session.conn.evaluate(old, 'scrollY') == 900)
    session.cmd(type='tab.mute', tabId=tab, value=True)
    wait_for(lambda: by_id(tab)['muted'])
    session.cmd(type='tab.activate', tabId=notes)
    session.cmd(type='tab.pin', tabId=tab, value=True)
    protected(tab)
    session.cmd(type='tab.pin', tabId=tab, value=False)
    session.cmd(type='shell.set-chrome-layout', layout=dict(preset='sidebar', side='left', address='top'), scope='window')
    time.sleep(.5)
    row = 62 + 34 * next(i for i, t in enumerate(tabs()) if t['id'] == tab)
    session.click_xy(98, row, button='right')
    session.shot('menu')
    session.click_xy(129, row + 54)
    wait_for(lambda: by_id(tab)['discarded'], timeout=5)
    wait_for(lambda: old not in contexts())
    assert by_id(tab)['title'] == 'Long page' and by_id(notes)['active']
    session.shot('unloaded', .3)
    print('Old browsing context destroyed, placeholder retained')
    session.cmd(type='tab.activate', tabId=tab)
    restored = loaded('Long page')
    ctx = restored['context']
    assert ctx != old and restored['active'] and restored['muted'], restored
    assert session.conn.evaluate(ctx, 'sessionStorage.getItem("sample")') == 'kept'
    assert session.conn.evaluate(ctx, 'typeof window.ephemeral') == 'undefined'
    wait_for(lambda: session.conn.evaluate(ctx, 'scrollY') == 900)
    print('Restored storage, mute and scroll position')
    tab = restored['id']
    session.cmd(type='tab.back', tabId=tab)
    assert loaded('Before')['active']
    session.cmd(type='tab.activate', tabId=notes)
    session.cmd(type='tab.unload', tabId=tab)
    wait_for(lambda: by_id(tab)['discarded'])
    session.cmd(type='tab.close', tabId=tab)
    assert len(tabs()) == 1 and by_id(notes)['active']
    session.cmd(type='tab.reopen')
    before = loaded('Before')
    assert before['active']
    print('History traversal, close while unloaded and reopen passed')


    if inactivity:
        session.cmd(type='tab.activate', tabId=notes)
        wait_for(lambda: by_id(before['id'])['discarded'], timeout=76)
        assert before['context'] not in contexts()
        session.cmd(type='tab.activate', tabId=before['id'])
        assert loaded('Before')['active']
        print('Inactivity timeout unload and resume passed')

    root = next(t['id'] for t in tabs() if t['active'])
    session.cmd(type='tab.new-child', tabId=root, url=url + '/long')
    child = loaded('Long page')['id']
    assert by_id(child)['parentId'] == root
    session.cmd(type='tab.activate', tabId=notes)
    session.cmd(type='tab.unload', tabId=root)
    wait_for(lambda: by_id(root)['discarded'])
    session.cmd(type='tab.close-group', tabId=root)
    wait_for(lambda: len(tabs()) == 1)
    assert by_id(notes)['active']
    print('Closing a group with an unloaded parent passed')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--browser', type=Path, default=engine_build() / 'bin/ladybird')
    parser.add_argument('--inactivity', action='store_true')
    args = parser.parse_args()
    out = ROOT / 'artifacts' / ('rune-discard-' + time.strftime('%Y%m%d-%H%M%S'))
    print(out)
    server = golden['GoldenFixtureServer']()
    with ThreadingHTTPServer(('127.0.0.1', 0), Fixture) as pages:
        threading.Thread(target=pages.serve_forever, daemon=True).start()
        try:
            with Session(out, args.browser.resolve(), server.start(), 'rune') as session:
                check(session, f'http://127.0.0.1:{pages.server_port}', args.inactivity)
        finally:
            pages.shutdown()
            server.stop()
