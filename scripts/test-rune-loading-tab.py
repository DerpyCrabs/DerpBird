#!/usr/bin/env python3
"""Hold a restored page before response headers and check the visible tab identity."""
import runpy
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from build_config import ROOT
from desktop_perf_harness import wait_for

golden = runpy.run_path(str(ROOT / 'scripts/capture-rune-golden.py'))


class Fixture(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path == '/destination':
            self.send_response(200)
            self.end_headers()
            return self.wfile.write(b'<title>Destination</title>')
        if self.path != '/slow':
            return self.send_error(404)
        self.server.requested.set()
        self.server.release.wait(10)
        if self.server.redirect:
            self.send_response(302)
            self.send_header('Location', '/destination')
            self.end_headers()
            return
        self.send_response(200)
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        self.wfile.write(b'<title>Slow document</title>')


def check(s, server):
    url = f'http://127.0.0.1:{server.server_port}/slow'

    def active():
        return next(t for t in s.snap()['tabs'] if t['active'])

    def loaded():
        tab = active()
        return tab['title'] == 'Slow document' and not tab['loading']

    notes = active()['id']
    s.cmd(type='tab.create', url=url)
    wait_for(loaded)
    s.cmd(type='tab.activate', tabId=notes)
    s.cmd(type='window.close')
    assert s.browser.wait(timeout=10) == 0
    s.conn.close()
    s.conn = None
    s.launch_browser('restore.log')
    for mode in ('session', 'unload'):
        notes = active()['id']
        tab = next(t for t in s.snap()['tabs'] if t['url'] == url)
        if mode == 'unload':
            s.cmd(type='tab.unload', tabId=tab['id'])
            wait_for(lambda: any(t['discarded'] for t in s.snap()['tabs']))
            server.redirect = True
        server.requested.clear()
        server.release.clear()
        try:
            s.cmd(type='tab.activate', tabId=tab['id'])
            assert server.requested.wait(5), (mode, s.snap()['tabs'])
            samples = [active() for _ in range(5)]
            s.shot(mode)
            samples.append(active())
            print(mode, [(t['url'], t['title'], t['loading']) for t in samples])
            assert all(t['url'] == url and t['title'] == 'Slow document'
                       and not t['blankNewTab'] for t in samples)
            assert samples[-1]['loading']
        finally:
            server.release.set()
        if mode == 'unload':
            wait_for(lambda: active()['title'] == 'Destination')
            assert active()['url'] == url.replace('/slow', '/destination')
        else:
            wait_for(loaded)
        s.cmd(type='tab.activate', tabId=notes)


if __name__ == '__main__':
    browser = golden['test_browser'](__doc__)
    fixture = golden['GoldenFixtureServer']()
    out = ROOT / 'artifacts' / time.strftime('loading-tab-%Y%m%d-%H%M%S')
    print(out)
    with ThreadingHTTPServer(('127.0.0.1', 0), Fixture) as server:
        server.release = threading.Event()
        server.redirect = False
        server.release.set()
        server.requested = threading.Event()
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            with golden['GoldenSession'](out, browser, fixture.start(), 'rune', restore=True) as session:
                check(session, server)
        finally:
            fixture.stop()
            server.shutdown()
