#!/usr/bin/env python3
"""Exercise domain overrides, error-page retry and tab close with isolated Wayland input."""
import json
import runpy
import socketserver
import threading
import time
from contextlib import ExitStack
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from PIL import Image, ImageChops

from build_config import ROOT
from desktop_perf_harness import wait_for

golden = runpy.run_path(str(ROOT / 'scripts/capture-rune-golden.py'))


class Proxy(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.send_header('Content-Type', 'text/html')
        self.end_headers()
        self.wfile.write(b'<title>Via proxy</title>')

    def do_CONNECT(self):
        self.server.tunnels.append(self.path)
        self.send_error(502)


class BrokenTLS(socketserver.BaseRequestHandler):
    def handle(self):
        if self.request.recv(4096).startswith(b'\x16'):
            self.server.attempts += 1
        self.request.sendall(b'HTTP/1.1 400 Invalid\r\nConnection: close\r\n\r\n')


class Session(golden['GoldenSession']):
    def launch_browser(self, log, *urls):
        self.env['DERPBIRD_PROFILE'] = str(self.profile)
        path = self.profile / 'config/DerpBirdProxy.json'
        config = json.loads(path.read_text())
        profiles = config['options']
        # The switch profile defaults to direct and deliberately comes first.
        fixed = profiles.pop('+Work Proxy')
        fixed['fallbackProxy']['port'] = self.proxy_port
        profiles['+Work Proxy'] = fixed
        path.write_text(json.dumps(config))
        super().launch_browser(log, *urls)


def check(session, proxy, tls):
    def loaded(prefix):
        return wait_for(lambda: next((t for t in session.snap()['tabs'] if t['active']
                                      and not t['loading'] and t['title'].startswith(prefix)), None), 6)

    def header(name):
        with Image.open(session.shot(name)) as frame:
            return frame.convert('RGB').crop((18, 92, 245, 120))

    def toggle():
        session.click_xy(176, 20)
        opened = header('open')
        session.click_xy(235, 304)
        return opened

    def dismiss(opened, name):
        assert not ImageChops.difference(opened, header(name)).getbbox(), 'menu closed on toggle'
        session.click_xy(295, 600)  # On the page directly below the menu.
        assert ImageChops.difference(opened, header(name + '-closed')).getbbox(), 'menu stayed open'

    session.cmd(type='shell.set-chrome-layout', scope='window',
                layout=dict(preset='compact', side='left', address='top'))
    session.cmd(type='shell.set-sidebar-width', scope='window', width=260)
    session.cmd(type='tab.create', url=session.base_url + '/Release', private=False)
    loaded('Release')
    opened = toggle()
    loaded('Via proxy')
    state = session.rpc({'type': 'proxy.get'})
    assert state['active'] == 'direct'
    assert state['options']['-derpbirdDomainRules']['127.0.0.1'] == 'Work Proxy'
    dismiss(opened, 'proxied')
    session.click_xy(239, 140)
    loaded('Notes')
    assert len(session.snap()['tabs']) == 1

    address = f'127.0.0.1:{tls.server_address[1]}'
    session.cmd(type='tab.create', url=f'https://{address}/failed', private=False)
    loaded('Can’t reach')
    assert address in proxy.tunnels and not tls.attempts
    opened = toggle()
    wait_for(lambda: tls.attempts, 5)
    loaded('Can’t reach')
    dismiss(opened, 'direct-error')
    before = tls.attempts
    session.click_xy(826, 282)  # Try again on the network error page.
    wait_for(lambda: tls.attempts > before, 5)
    session.shortcut('w')
    loaded('Notes')
    assert len(session.snap()['tabs']) == 1
    session.click_xy(176, 20)
    opened = header('profiles')
    session.click_xy(105, 252)
    wait_for(lambda: session.rpc({'type': 'proxy.get'})['active'] == 'Work Proxy', 5)
    assert not ImageChops.difference(opened, header('selected')).getbbox()
    session.click_xy(105, 145)
    wait_for(lambda: session.rpc({'type': 'proxy.get'})['active'] == 'direct', 5)
    dismiss(opened, 'direct')
    print('Profile selection, domain routing, dismissal, tab close and TLS retry passed')


if __name__ == '__main__':
    browser = golden['test_browser'](__doc__)
    out = ROOT / 'artifacts' / ('rune-proxy-domain-' + time.strftime('%Y%m%d-%H%M%S'))
    print(out)
    with ExitStack() as stack:
        fixture = golden['GoldenFixtureServer']()
        stack.callback(fixture.stop)
        proxy = stack.enter_context(ThreadingHTTPServer(('127.0.0.1', 0), Proxy))
        proxy.tunnels = []
        tls = stack.enter_context(socketserver.ThreadingTCPServer(('127.0.0.1', 0), BrokenTLS))
        tls.attempts = 0
        for server in (proxy, tls):
            threading.Thread(target=server.serve_forever, daemon=True).start()
            stack.callback(server.shutdown)
        session = Session(out, browser, fixture.start(), 'rune')
        session.proxy_port = proxy.server_port
        with session:
            check(session, proxy, tls)
