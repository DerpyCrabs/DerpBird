#!/usr/bin/env python3
"""Capture golden screenshots and transition frames of all DerpBird UI states on headless Sway."""
import argparse
import importlib.util
import base64
import io
import json
import os
import signal
import subprocess
import sys
import tempfile
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
from build_config import engine_build
from desktop_perf_harness import NativeConnection, stop_process, wait_for
from test_compositor import gpu_environment, sway_executable


def test_browser(description):
    parser = argparse.ArgumentParser(description=description)
    parser.add_argument('--browser', type=Path, default=engine_build() / 'bin/ladybird')
    browser = parser.parse_args().browser.resolve(strict=True)
    print('Testing', browser)
    return browser


class GoldenFixtureServer:
    def __init__(self):
        png = io.BytesIO()
        Image.new('RGB', (16, 16), '#68b9ff').save(png, format='PNG')
        self.favicon_png = png.getvalue()
        self.server = None
        self.port = 0

    def start(self):
        favicon = self.favicon_png
        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                path = self.path.split('?')[0]
                if path == '/sign-in' and self.headers.get('Authorization') != 'Basic ' + base64.b64encode(b'sample:fixture').decode():
                    self.send_response(401)
                    self.send_header('WWW-Authenticate', 'Basic realm="Rune dialog fixture"')
                    self.send_header('Content-Length', '0')
                    self.end_headers()
                    return
                if path == '/favicon.ico':
                    self.send_response(200)
                    self.send_header('Content-Type', 'image/png')
                    self.end_headers()
                    self.wfile.write(favicon)
                    return
                if path == '/api/data.json':
                    body = json.dumps({'status': 'ok', 'items': [{'id': 1, 'name': 'alpha'}, {'id': 2, 'name': 'beta'}]}).encode()
                    self.send_response(200)
                    self.send_header('Content-Type', 'application/json')
                    self.end_headers()
                    self.wfile.write(body)
                    return
                if path == '/app.js':
                    body = b'console.log("DerpBird golden ready");\nconsole.warn("Sample warning");\nfetch("/api/data.json");\n'
                    self.send_response(200)
                    self.send_header('Content-Type', 'application/javascript')
                    self.end_headers()
                    self.wfile.write(body)
                    return
                if path == '/download.txt':
                    body = b'DerpBird sample downloaded file content\n' * 64
                    self.send_response(200)
                    self.send_header('Content-Type', 'application/octet-stream')
                    self.send_header('Content-Disposition', 'attachment; filename="sample-report.txt"')
                    self.send_header('Content-Length', str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)
                    return
                name = path.strip('/') or 'Home'
                colors = {
                    'Notes': '#24292e',
                    'Docs': '#1f262c',
                    'Release': '#2a2428',
                    'Media': '#222826',
                    'ChildA': '#262830',
                    'ChildB': '#29262f',
                }
                bg = colors.get(name, '#23252a')
                html = f'''<!doctype html>
<html><head><meta charset="utf-8"><title>{name}</title>
<link rel="icon" href="/favicon.ico">
<style>body{{margin:32px;background:{bg};color:#e5e7eb;font:18px/1.5 sans-serif}}h1{{margin:0 0 12px}}.card{{padding:16px;border-radius:10px;background:#ffffff10}}</style>
</head><body>
<h1>{name}</h1>
<div class="card"><p>DerpBird golden test page for {name}. Searchable needle keyword needle.</p></div>
<script>window.initialViewport = [innerWidth, innerHeight, document.visibilityState]</script>
<script src="/app.js"></script>
</body></html>'''.encode()
                self.send_response(200)
                self.send_header('Content-Type', 'text/html; charset=utf-8')
                self.end_headers()
                self.wfile.write(html)

            def log_message(self, *_):
                pass

        try:
            self.server = ThreadingHTTPServer(('127.0.0.1', 18923), Handler)
        except OSError:
            self.server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        self.port = self.server.server_port
        Thread(target=self.server.serve_forever, daemon=True).start()
        return f'http://127.0.0.1:{self.port}'

    def stop(self):
        if self.server:
            self.server.shutdown()
            self.server.server_close()


class GoldenSession:
    width, height = 1280, 800

    def __init__(self, out_dir: Path, binary: Path, base_url: str, mode: str, *, restore=False):
        self.restore = restore
        self.out = out_dir
        self.binary = binary.resolve()
        self.base_url = base_url
        self.mode = mode
        self.temp = None
        self.compositor = self.keyboard = self.browser = None
        self.pointer = self.conn = None
        self.logs = []
        self.metrics = {}

    def __enter__(self):
        self.out.mkdir(parents=True, exist_ok=True)
        self.temp = tempfile.TemporaryDirectory(prefix='golden-', dir=ROOT / 'artifacts')
        self.runtime = Path(self.temp.name) / 'r'
        self.runtime.mkdir(mode=0o700)
        sway_conf = self.out / 'sway.conf'
        sway_conf.write_text(
            f'output HEADLESS-1 resolution {self.width}x{self.height}\n'
            'output * bg #111114 solid_color\n'
            'default_border none\n'
            'default_floating_border none\n'
            'seat seat0 hide_cursor 100\n'
        )
        compositor = sway_executable()
        self.env = dict(
            gpu_environment(),
            XDG_RUNTIME_DIR=str(self.runtime),
            NO_PROXY='127.0.0.1,localhost',
            no_proxy='127.0.0.1,localhost',
        )
        for key in ('WAYLAND_DISPLAY', 'WAYLAND_SOCKET', 'DISPLAY', 'SWAYSOCK', 'LD_LIBRARY_PATH',
                    'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy',
                    'DERPBIRD_PROFILE', 'DERPBIRD_AGENT', 'DERPBIRD_AGENT_WINDOW', 'DERPBIRD_AUTOMATION_SOCKET'):
            self.env.pop(key, None)

        self.compositor = self._launch(
            [compositor, '-c', sway_conf], 'compositor.log',
            dict(self.env, LD_LIBRARY_PATH=str(compositor.parent.parent / 'lib'))
        )
        def display_ready():
            if self.compositor.poll() is not None:
                raise RuntimeError('Compositor exited early')
            return next((p.name for p in self.runtime.glob('wayland-*') if p.is_socket()), None)

        self.env.update(WAYLAND_DISPLAY=wait_for(display_ready), DERPBIRD_UI='1')
        self.keyboard = self._launch(['wtype', '-s', '3600000'], 'keyboard.log', self.env)

        home = Path(self.temp.name) / 'home'
        (home / 'Downloads').mkdir(parents=True)
        self.env.update(HOME=str(home), XDG_CONFIG_HOME=str(home / '.config'),
                        XDG_DATA_HOME=str(home / '.local/share'), XDG_CACHE_HOME=str(home / '.cache'),
                        DBUS_SESSION_BUS_ADDRESS='disabled:')
        profile = Path(self.temp.name) / 'profile'
        (profile / 'config').mkdir(parents=True)
        (profile / 'data').mkdir()
        (profile / 'config/Settings.json').write_text(json.dumps({
            'firstRunComplete': True,
            'restorePreviousSession': self.restore,
            'derpbirdSessionRestoreInitialized': True,
            'backgroundNetworking': {'enabled': False},
            'searchEngine': {'suggestions': False},
        }))
        # Seed a sample proxy profile so Proxy switcher shows profiles & toggle cleanly.
        (profile / 'config/DerpBirdProxy.json').write_text(json.dumps({
            'revision': 1,
            'active': 'direct',
            'options': {
                'schemaVersion': 2,
                '+Work Proxy': {
                    'name': 'Work Proxy',
                    'profileType': 'FixedProfile',
                    'color': '#68b9ff',
                    'fallbackProxy': {'scheme': 'http', 'host': '127.0.0.1', 'port': 18080},
                },
                '+Auto Rules': {
                    'name': 'Auto Rules',
                    'profileType': 'SwitchProfile',
                    'color': '#8bc9a8',
                    'defaultProfileName': 'direct',
                    'rules': [],
                },
            },
        }))

        self.profile = profile
        self.launch_browser('browser.log', f'{self.base_url}/Notes')

        spec = importlib.util.spec_from_file_location('desktop_pointer', ROOT / 'scripts/test-shell-surface-transitions.py')
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        self.pointer = module.Pointer(self.env, [self.width, self.height])

        # Establish focus on content area and let initial paint settle.
        self.shell_ctx = None
        if self.mode == 'effectweb':
            self.shell_ctx = wait_for(
                lambda: next((t['context'] for t in self.conn.request('browsingContext.getTree')['contexts']
                              if t['url'] == 'about:derpbird'), None),
                20
            )
        time.sleep(0.6)
        self.click_xy(700, 400)
        time.sleep(0.3)
        return self

    def launch_browser(self, log, *urls):
        self.browser = self._launch(
            [self.binary, '--profile-path', self.profile, *urls],
            log, self.env
        )
        def socket_ready():
            if self.browser.poll() is not None:
                raise RuntimeError('Browser exited early')
            return next(self.runtime.glob('derpbird-automation-*.sock'), None)

        self.conn = NativeConnection(wait_for(socket_ready, 30))
        wait_for(lambda: any(t['url'].startswith(self.base_url) for w in self.windows() for t in w['tabs']), 30)

    def __exit__(self, *_):
        if self.conn:
            self.conn.close()
        if self.pointer:
            self.pointer.close()
        stop_process(self.browser)
        stop_process(self.keyboard)
        stop_process(self.compositor)
        for f in self.logs:
            f.close()
        if self.temp:
            self.temp.cleanup()

    def _launch(self, cmd, name, env):
        log = (self.out / name).open('wb')
        self.logs.append(log)
        return subprocess.Popen(list(map(str, cmd)), env=env, stdout=log, stderr=subprocess.STDOUT, start_new_session=True)

    def windows(self):
        return self.conn.request('derpbird.windows')['windows']

    def win_id(self):
        return self.windows()[0]['windowId']

    def rpc(self, payload):
        return self.conn.request('derpbird.request', windowId=self.win_id(), payload=payload)

    def cmd(self, **command):
        return self.rpc({'type': 'command', 'command': command})

    def snap(self):
        return self.rpc({'type': 'snapshot'})

    def click_xy(self, x, y, button='left'):
        self.pointer.move(x, y)
        time.sleep(0.06)
        code = 273 if button == 'right' else 274 if button == 'middle' else 272
        self.pointer.send(5, 2, int(time.monotonic() * 1000) & 0xffffffff, code, 1)
        self.pointer.send(5, 4)
        time.sleep(0.04)
        self.pointer.send(5, 2, int(time.monotonic() * 1000) & 0xffffffff, code, 0)
        self.pointer.send(5, 4)
        time.sleep(0.15)

    def keys(self, *args):
        subprocess.run(['wtype', *args], env=self.env, check=True, timeout=10, stdout=subprocess.DEVNULL)

    def shortcut(self, key, mod='ctrl'):
        self.keys('-M', mod, '-k', key, '-m', mod)

    def shot(self, name, settle=0.25):
        if settle > 0:
            time.sleep(settle)
        path = self.out / f'{name}.png'
        subprocess.run(['grim', str(path)], env=self.env, check=True, timeout=5)
        print(f'  captured {name}.png', flush=True)
        return path

    def burst(self, prefix, count, interval=0.05):
        for i in range(count):
            subprocess.run(['grim', str(self.out / f'{prefix}_f{i}.png')], env=self.env, check=True, timeout=5)
            time.sleep(interval)
        print(f'  captured burst {prefix}_f0..f{count-1}.png', flush=True)

    def record_effectweb_metrics(self, label):
        if not self.shell_ctx:
            return
        try:
            js = '''JSON.stringify((() => {
              const out = {};
              for (const [k, sel] of [
                ['content', '#content-surface'],
                ['nav', '.navigation'],
                ['tabs', '.tabs'],
                ['address', '#location'],
                ['proxyBtn', 'button[aria-label="Proxy switcher"]'],
                ['vsrBtn', 'button[aria-label="Video Super Resolution"]'],
                ['menuBtn', 'button[aria-label="Menu"]'],
                ['downloadsBtn', 'button[aria-label="Downloads"]'],
                ['workspaceBtn', '[data-workspace-trigger]'],
                ['newTabBtn', '.new-tab'],
                ['findBar', '.find-bar'],
                ['popup', '.proxy-popup, .vsr-popup, .browser-menu, .tab-menu, .chrome-menu, .page-sources-popup, #downloads-popover, .address-suggestions, .address-palette, .workspace-popover, dialog[open]'],
              ]) {
                const el = document.querySelector(sel);
                if (el) {
                  const r = el.getBoundingClientRect();
                  if (r.width > 0 && r.height > 0) out[k] = {x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height)};
                }
              }
              out.tabRects = [...document.querySelectorAll('.tab')].map(el => {
                const r = el.getBoundingClientRect();
                return {id: el.querySelector('[data-tab-id]')?.dataset.tabId, x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height)};
              });
              return out;
            })())'''
            data = json.loads(self.conn.evaluate(self.shell_ctx, js))
            self.metrics[label] = data
        except Exception as e:
            print(f'  warn metrics {label}: {e}', flush=True)


def run_capture(session: GoldenSession, ref_metrics: dict):
    def pos(label, key, fallback):
        m = session.metrics.get(label) or ref_metrics.get(label) or {}
        box = m.get(key)
        if box:
            return box['x'] + box['w'] / 2, box['y'] + box['h'] / 2
        return fallback

    # 1. Seed tabs: Notes, Docs, Release, Media + tree children + pinned + muted
    for page in ('Docs', 'Release', 'Media'):
        session.cmd(**{'type': 'tab.create', 'url': f'{session.base_url}/{page}', 'private': False})
        time.sleep(0.25)
    wait_for(lambda: len(session.snap()['tabs']) >= 4, 15)
    tabs = session.snap()['tabs']
    by_title = {t['title']: t['id'] for t in tabs}
    # Create a tree child under Docs
    session.cmd(**{'type': 'tab.new-child', 'tabId': by_title['Docs']})
    time.sleep(0.25)
    tabs = session.snap()['tabs']
    child_id = next(t['id'] for t in tabs if t.get('parentId') == by_title['Docs'])
    session.cmd(**{'type': 'tab.navigate', 'tabId': child_id, 'url': f'{session.base_url}/ChildA'})
    time.sleep(0.35)
    # Pin Notes, mute Media, create second workspace
    session.cmd(**{'type': 'tab.pin', 'tabId': by_title['Notes'], 'value': True})
    session.cmd(**{'type': 'tab.mute', 'tabId': by_title['Media'], 'value': True})
    session.cmd(**{'type': 'tab.activate', 'tabId': by_title['Docs']})
    time.sleep(0.4)

    # Create a second workspace and switch back to Default so workspace switcher is visible
    session.cmd(**{'type': 'workspace.create', 'name': 'Entertainment', 'icon': 'home', 'color': 'lilac'})
    time.sleep(0.3)
    default_ws = session.snap()['workspaces']['items'][0]['id']
    session.cmd(**{'type': 'workspace.switch', 'id': default_ws})
    time.sleep(0.4)

    # Move pointer away from chrome to neutral page area
    session.pointer.move(700, 400)
    time.sleep(0.2)

    # --- LAYOUTS ---
    session.cmd(**{'type': 'shell.set-chrome-layout', 'layout': {'preset': 'sidebar', 'side': 'left', 'address': 'top'}, 'scope': 'global'})
    session.shot('01_layout_sidebar_left_top_dark', 0.4)
    session.record_effectweb_metrics('sidebar_left_top')

    session.cmd(**{'type': 'shell.set-appearance', 'theme': 'light', 'alwaysClose': True})
    session.shot('02_layout_sidebar_left_top_light', 0.35)
    session.cmd(**{'type': 'shell.set-appearance', 'theme': 'dark', 'alwaysClose': True})
    time.sleep(0.25)

    session.cmd(**{'type': 'shell.set-chrome-layout', 'layout': {'preset': 'sidebar', 'side': 'right', 'address': 'top'}, 'scope': 'window'})
    session.shot('03_layout_sidebar_right_top', 0.35)

    session.cmd(**{'type': 'shell.set-chrome-layout', 'layout': {'preset': 'sidebar', 'side': 'left', 'address': 'bottom'}, 'scope': 'window'})
    session.shot('04_layout_sidebar_left_bottom', 0.35)

    session.cmd(**{'type': 'shell.set-chrome-layout', 'layout': {'preset': 'classic', 'side': 'left', 'address': 'top'}, 'scope': 'window'})
    session.shot('05_layout_classic_dark', 0.35)
    session.record_effectweb_metrics('classic')

    session.cmd(**{'type': 'shell.set-chrome-layout', 'layout': {'preset': 'bottom', 'side': 'left', 'address': 'bottom'}, 'scope': 'window'})
    session.shot('06_layout_bottom_dark', 0.35)

    session.cmd(**{'type': 'shell.set-chrome-layout', 'layout': {'preset': 'compact', 'side': 'left', 'address': 'top'}, 'scope': 'window'})
    session.shot('07_layout_compact_left_dark', 0.35)
    session.record_effectweb_metrics('compact')

    # Compact address palette (Ctrl+L)
    session.shortcut('l')
    time.sleep(0.25)
    session.keys('Docs')
    session.shot('08_layout_compact_palette', 0.35)
    session.keys('-k', 'Escape')
    time.sleep(0.2)

    # Auto-hide hidden & revealed transition burst
    session.cmd(**{'type': 'shell.set-chrome-layout', 'layout': {'preset': 'sidebar', 'side': 'left', 'address': 'top', 'autoHide': True}, 'scope': 'window'})
    session.pointer.move(700, 400)
    session.shot('09_layout_autohide_hidden', 0.45)
    session.pointer.move(1, 300)
    time.sleep(0.05)
    session.pointer.move(2, 305)
    time.sleep(0.08)
    session.burst('10_anim_autohide_reveal', 6, 0.045)
    session.shot('10_layout_autohide_revealed', 0.3)
    session.pointer.move(700, 400)
    time.sleep(0.2)

    # Reset back to sidebar left/top
    session.cmd(**{'type': 'shell.reset-window-layout'})
    time.sleep(0.35)

    # --- PIN ANIMATION BURST ---
    session.cmd(**{'type': 'tab.pin', 'tabId': by_title['Release'], 'value': True})
    session.burst('11_anim_pin', 5, 0.055)
    session.shot('12_tabs_pinned_two', 0.2)
    session.cmd(**{'type': 'tab.pin', 'tabId': by_title['Release'], 'value': False})
    time.sleep(0.35)

    # --- SPLIT VIEWS ---
    session.cmd(**{'type': 'tab.split', 'tabId': by_title['Release'], 'targetId': by_title['Media'], 'edge': 'right'})
    session.shot('13_tabs_split_horizontal', 0.45)
    session.cmd(**{'type': 'split.switch', 'tabId': by_title['Release']})
    session.shot('14_tabs_split_vertical', 0.45)
    # Dissolve split by pinning/unpinning or switching back to Docs
    session.cmd(**{'type': 'tab.activate', 'tabId': by_title['Docs']})
    time.sleep(0.3)

    # --- TAB DRAG TRANSITION BURST ---
    tabs_m = (session.metrics.get('sidebar_left_top') or ref_metrics.get('sidebar_left_top') or {}).get('tabRects', [])
    if len(tabs_m) >= 3:
        src = tabs_m[1]
        dst = tabs_m[3] if len(tabs_m) > 3 else tabs_m[2]
        sx, sy = src['x'] + src['w'] / 2, src['y'] + src['h'] / 2
        dx, dy = dst['x'] + dst['w'] / 2, dst['y'] + dst['h'] / 2
        session.pointer.move(sx, sy)
        time.sleep(0.08)
        session.pointer.button(True)
        time.sleep(0.06)
        for step in range(4):
            t = (step + 1) / 4.0
            session.pointer.move(sx + (dx - sx) * t, sy + (dy - sy) * t)
            time.sleep(0.05)
            session.shot(f'14b_anim_tab_drag_f{step}', 0.0)
        session.keys('-k', 'Escape')
        time.sleep(0.05)
        session.pointer.button(False)
        time.sleep(0.25)

    # --- TAB CONTEXT MENU & CHROME CONTEXT MENU ---
    if len(tabs_m) >= 2:
        t = tabs_m[1]
        session.click_xy(t['x'] + t['w'] / 2, t['y'] + t['h'] / 2, button='right')
        session.shot('15_tab_context_menu', 0.3)
        session.keys('-k', 'Escape')
        time.sleep(0.2)

    session.click_xy(90, 620, button='right')
    session.shot('16_chrome_context_menu', 0.3)
    # Hover "Window layout" row in chrome context menu (first item)
    session.pointer.move(140, 636)
    session.shot('16b_submenu_layout', 0.35)
    session.keys('-k', 'Escape')
    time.sleep(0.2)

    # --- QUICK POPOVERS & MENUS ---
    # Browser menu
    mx, my = pos('sidebar_left_top', 'menuBtn', (1258, 20))
    session.click_xy(mx, my)
    session.shot('17_menu_browser', 0.3)
    # Styles on this page (y ~ 368 in menu)
    session.click_xy(1080, 368)
    session.shot('17b_popover_page_styles', 0.35)
    session.keys('-k', 'Escape')
    time.sleep(0.2)

    # Scripts on this page (y ~ 398 in menu)
    session.click_xy(mx, my)
    time.sleep(0.2)
    session.click_xy(1080, 398)
    session.shot('17c_popover_page_scripts', 0.35)
    session.keys('-k', 'Escape')
    time.sleep(0.2)

    # Passwords dialog (y ~ 538 in menu)
    session.click_xy(mx, my)
    time.sleep(0.2)
    session.click_xy(1080, 538)
    session.shot('24b_dialog_passwords', 0.4)
    session.keys('-k', 'Escape')
    time.sleep(0.25)

    # VSR popup
    vx, vy = pos('sidebar_left_top', 'vsrBtn', (1226, 20))
    session.click_xy(vx, vy)
    session.shot('18_popover_vsr', 0.3)
    session.keys('-k', 'Escape')
    time.sleep(0.2)

    # Proxy switcher popup
    px, py = pos('sidebar_left_top', 'proxyBtn', (1194, 20))
    session.click_xy(px, py)
    session.shot('19_popover_proxy', 0.35)
    session.keys('-k', 'Escape')
    time.sleep(0.2)

    # Workspace switcher popup + editor
    wx, wy = pos('sidebar_left_top', 'workspaceBtn', (98, 778))
    session.click_xy(wx, wy)
    session.shot('20_popover_workspaces', 0.3)
    session.click_xy(98, 735)
    session.shot('20b_workspace_editor', 0.35)
    session.keys('-k', 'Escape')
    time.sleep(0.2)

    # Address bar suggestions
    session.shortcut('l')
    time.sleep(0.2)
    session.keys('Docs')
    session.shot('21_address_suggestions', 0.35)
    session.keys('-k', 'Escape')
    time.sleep(0.2)

    # Find in page
    session.cmd(**{'type': 'tab.find', 'tabId': by_title['Docs']})
    time.sleep(0.2)
    session.cmd(**{'type': 'tab.find-query', 'tabId': by_title['Docs'], 'query': 'needle', 'caseSensitive': False})
    session.shot('22_find_bar', 0.35)
    session.cmd(**{'type': 'tab.find-end', 'tabId': by_title['Docs']})
    time.sleep(0.2)

    # --- DIALOGS ---
    # JS alert dialog
    docs_ctx = next((t['context'] for w in session.windows() for t in w['tabs'] if t['id'] == by_title['Docs'] and t.get('context')), None)
    if docs_ctx:
        # Trigger alert asynchronously via setTimeout so callFunction returns immediately
        session.conn.evaluate(docs_ctx, '(setTimeout(() => alert("Confirm golden dialog text"), 50), true)')
        session.shot('23_dialog_alert', 0.45)
        session.keys('-k', 'Return')
        time.sleep(0.25)

    # Bookmark dialog (Ctrl+D / tab.bookmark)
    session.cmd(**{'type': 'tab.bookmark', 'tabId': by_title['Docs']})
    session.shot('24_dialog_bookmark', 0.35)
    session.keys('-k', 'Escape')
    time.sleep(0.25)

    # Downloads popover (trigger a small download, then click Downloads toolbar button)
    session.cmd(**{'type': 'tab.navigate', 'tabId': by_title['Media'], 'url': f'{session.base_url}/download.txt'})
    time.sleep(0.6)
    session.cmd(**{'type': 'tab.activate', 'tabId': by_title['Docs']})
    time.sleep(0.3)
    session.record_effectweb_metrics('after_download')
    dx, dy = pos('after_download', 'downloadsBtn', (1162, 20))
    session.click_xy(dx, dy)
    session.shot('24c_popover_downloads', 0.35)
    session.keys('-k', 'Escape')
    time.sleep(0.2)

    # --- DEVTOOLS ---
    session.cmd(**{'type': 'tab.inspect', 'tabId': by_title['Docs']})
    session.shot('25_devtools_elements', 0.8)
    # Click Console, Sources, Network tabs in DevTools header (right-docked at ~x=845..1280, y=42..72)
    session.click_xy(995, 58)
    session.shot('26_devtools_console', 0.35)
    session.click_xy(1065, 58)
    session.shot('27_devtools_sources', 0.35)
    session.click_xy(1135, 58)
    session.shot('28_devtools_network', 0.35)

    # Save metrics if collected
    if session.metrics:
        (session.out / 'metrics.json').write_text(json.dumps(session.metrics, indent=2))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--out', type=Path, required=True)
    parser.add_argument('--mode', choices=['effectweb', 'rune'], default='effectweb')
    parser.add_argument('--ref-metrics', type=Path, default=None)
    parser.add_argument('--browser', type=Path, default=engine_build() / 'bin/ladybird')
    args = parser.parse_args()

    ref_metrics = json.loads(args.ref_metrics.read_text()) if args.ref_metrics and args.ref_metrics.is_file() else {}
    server = GoldenFixtureServer()
    base_url = server.start()
    try:
        with GoldenSession(args.out, args.browser, base_url, args.mode) as session:
            run_capture(session, ref_metrics)
        print(f'Golden capture complete in {args.out}')
    finally:
        server.stop()


if __name__ == '__main__':
    main()
