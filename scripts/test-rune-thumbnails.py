#!/usr/bin/env python3
"""Exercise Rune download previews, file actions and bidirectional Wayland drag-and-drop on isolated Sway."""
import argparse
import io
import os
import runpy
import shutil
import subprocess
import select
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

from PIL import Image, ImageChops

from build_config import ROOT, engine_build
from desktop_perf_harness import wait_for

golden = runpy.run_path(str(ROOT / 'scripts/capture-rune-golden.py'))

SWATCH_RGB = (255, 0, 204)
SWATCH_NAME = 'swatch #1.png'
PANEL_BOX = (840, 32, 1200, 360)


class ThumbnailFixtureServer:
    def __init__(self):
        png = io.BytesIO()
        Image.new('RGB', (64, 64), SWATCH_RGB).save(png, format='PNG')
        self.swatch_png = png.getvalue()
        fav = io.BytesIO()
        Image.new('RGB', (16, 16), '#68b9ff').save(fav, format='PNG')
        self.favicon_png = fav.getvalue()
        self.server = None
        self.port = 0

    def start(self):
        swatch_png = self.swatch_png
        favicon_png = self.favicon_png

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                path = self.path.split('?')[0]
                if path == '/favicon.ico':
                    self.send_response(200)
                    self.send_header('Content-Type', 'image/png')
                    self.send_header('Content-Length', str(len(favicon_png)))
                    self.end_headers()
                    self.wfile.write(favicon_png)
                    return
                if path == '/swatch.png':
                    self.send_response(200)
                    self.send_header('Content-Type', 'image/png')
                    self.send_header('Content-Length', str(len(swatch_png)))
                    self.end_headers()
                    self.wfile.write(swatch_png)
                    return
                html = (
                    '<!doctype html><html><head><meta charset="utf-8"><title>Thumbnails</title>'
                    '<link rel="icon" href="/favicon.ico">'
                    '<style>html,body{margin:0;height:100%;background:#1e2026;color:#e5e7eb;'
                    'font:16px/1.4 sans-serif}</style>'
                    '</head><body><p>Thumbnail fixture ready.</p></body></html>'
                ).encode()
                self.send_response(200)
                self.send_header('Content-Type', 'text/html; charset=utf-8')
                self.send_header('Content-Length', str(len(html)))
                self.end_headers()
                self.wfile.write(html)

            def log_message(self, *_):
                pass

        self.server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        self.port = self.server.server_port
        Thread(target=self.server.serve_forever, daemon=True).start()
        return f'http://127.0.0.1:{self.port}'

    def stop(self):
        if self.server:
            self.server.shutdown()
            self.server.server_close()


class ThumbnailSession(golden['GoldenSession']):
    def launch_browser(self, log, *urls):
        temp_root = Path(self.temp.name).resolve()
        home = Path(self.env['HOME']).resolve()
        assert home.is_relative_to(temp_root), home
        downloads_dir = home / 'Downloads'
        downloads_dir.mkdir(parents=True, exist_ok=True)
        config_home = Path(self.env['XDG_CONFIG_HOME']).resolve()
        assert config_home.is_relative_to(temp_root), config_home
        config_home.mkdir(parents=True, exist_ok=True)
        (config_home / 'user-dirs.dirs').write_text('XDG_DOWNLOAD_DIR="$HOME/Downloads"\n')

        for var in ('DBUS_STARTER_ADDRESS', 'GNOME_KEYRING_CONTROL', 'GTK_USE_PORTAL'):
            self.env.pop(var, None)
        self.env['XDG_DOWNLOAD_DIR'] = str(downloads_dir)

        assert Path(self.env['XDG_RUNTIME_DIR']).resolve().is_relative_to(temp_root)
        assert Path(self.profile).resolve().is_relative_to(temp_root)
        assert Path(self.env['XDG_DOWNLOAD_DIR']).resolve() == downloads_dir
        assert self.env.get('DBUS_SESSION_BUS_ADDRESS') == 'disabled:'
        assert shutil.which('ffmpeg'), 'ffmpeg must be available on PATH for thumbnail generation'
        self.opened = temp_root / 'opened-path'
        opener = self.runtime / 'xdg-open'
        opener.write_text('#!/bin/sh\nprintf "%s" "$1" > "$RUNE_TEST_OPENED"\n')
        opener.chmod(0o700)
        self.env.update(PATH=str(self.runtime) + os.pathsep + self.env['PATH'], RUNE_TEST_OPENED=str(self.opened))
        self.downloads_dir = downloads_dir
        super().launch_browser(log, *urls)


def count_swatch_pixels(image: Image.Image, box=PANEL_BOX) -> int:
    tr, tg, tb = SWATCH_RGB
    pixels = image.crop(box).tobytes()
    return sum(
        1 for r, g, b in zip(*[iter(pixels)] * 3)
        if abs(r - tr) <= 24 and abs(g - tg) <= 24 and abs(b - tb) <= 24
    )


def find_download(session, *, name=None, dl_id=None):
    for item in session.snap().get('downloads', []):
        if dl_id is not None and item.get('id') == dl_id:
            return item
        if name is not None and item.get('name') == name:
            return item
    return None


def check_file_drag(session, path, row_y):
    temp = Path(session.temp.name)
    xml = Path(subprocess.check_output(
        ['pkg-config', '--variable=pkgdatadir', 'wayland-protocols'], text=True
    ).strip()) / 'stable/xdg-shell/xdg-shell.xml'
    for mode, name in [('client-header', 'xdg-shell-client-protocol.h'), ('private-code', 'xdg-shell.c')]:
        subprocess.run(['wayland-scanner', mode, xml, temp / name], check=True)
    target = temp / 'drop-target'
    subprocess.run(['cc', '-std=c11', '-I', temp, ROOT / 'tests/native/wayland-drop-target.c',
                    temp / 'xdg-shell.c', '-lwayland-client', '-o', target], check=True)
    socket = next(session.runtime.glob('sway-ipc.*.sock'))
    for command in ('seat seat0 hide_cursor 0',
                    'for_window [app_id="derpbird-drop-target"] floating enable'):
        subprocess.run(['swaymsg', '-s', socket, command], env=session.env, check=True, stdout=subprocess.DEVNULL)
    with subprocess.Popen([target], env=session.env, stdout=subprocess.PIPE, text=True) as receiver:
        try:
            assert select.select([receiver.stdout], [], [], 5)[0] and receiver.stdout.readline().strip() == 'READY'
            time.sleep(0.2)
            session.pointer.move(965, row_y)
            time.sleep(0.1)
            session.pointer.button(True)
            try:
                for x, y in [(950, row_y), (920, row_y), (810, 240), (620, 385), (640, 400)]:
                    time.sleep(0.1)
                    session.pointer.move(x, y)
                session.shot('file-drag', 0.15)
            finally:
                session.pointer.button(False)
            received, _ = receiver.communicate(timeout=5)
            assert receiver.returncode == 0 and received.strip() == path.as_uri(), (received, path.as_uri())
        finally:
            if receiver.poll() is None:
                receiver.kill()
    assert path.is_file()


def drop_on_page(session, uri):
    client = Path(session.temp.name) / 'drop-target'
    with subprocess.Popen([client, '--send', uri], env=session.env, stdout=subprocess.PIPE, text=True) as sender:
        try:
            assert select.select([sender.stdout], [], [], 5)[0] and sender.stdout.readline().strip() == 'READY'
            time.sleep(0.2)
            session.pointer.move(640, 400)
            time.sleep(0.1)
            session.pointer.button(True)
            try:
                for x in (668, 737, 810, 920, 980):
                    time.sleep(0.1)
                    session.pointer.move(x, 400)
                time.sleep(0.1)
            finally:
                session.pointer.button(False)
            assert sender.wait(timeout=5) == 0
        finally:
            if sender.poll() is None:
                sender.kill()


def check_incoming(session, context, path):
    session.conn.evaluate(context, """(() => {
        document.body.innerHTML = '<div id="target" style="position:fixed;inset:0;background:#1e2026;color:white">Drop a file</div>';
        const target = document.querySelector('#target');
        target.ondragover = e => e.preventDefault();
        target.ondrop = async e => {
            e.preventDefault();
            const file = e.dataTransfer.files[0];
            const bytes = new Uint8Array(await file.arrayBuffer());
            target.textContent = file.name;
            window.dropped = [file.name, bytes.length, bytes.slice(0,4).join(',')].join('|');
        };
        return true;
    })()""")
    drop_on_page(session, path.as_uri())
    expected = f'{path.name}|{path.stat().st_size}|137,80,78,71'
    wait_for(lambda: session.conn.evaluate(context, 'window.dropped') == expected, 5)
    session.shot('file-received')
    # A handler that explicitly refuses a drop must not cause navigation.
    session.conn.evaluate(context, """(() => {
        document.querySelector('#target').ondrop = e => {
            e.preventDefault();
            e.dataTransfer.dropEffect = 'none';
            window.refused = true;
        };
        return true;
    })()""")
    drop_on_page(session, path.as_uri())
    wait_for(lambda: session.conn.evaluate(context, 'window.refused === true'), 5)
    time.sleep(0.2)
    assert session.conn.evaluate(context, 'window.refused === true && location.protocol === "http:"')
    # A document without a drop handler should instead open the dropped URL.
    session.conn.evaluate(context, "(document.body.innerHTML = '', true)")
    drop_on_page(session, path.as_uri())
    wait_for(lambda: session.snap()['tabs'][0]['url'] == path.as_uri(), 5)
    session.shot('file-opened')


def check(session):
    session.cmd(type='shell.set-chrome-layout', layout={'preset': 'sidebar', 'side': 'left', 'address': 'top'}, scope='global')
    time.sleep(0.35)
    assert session.snap().get('downloads', []) == [], session.snap().get('downloads')

    context = session.snap()['tabs'][0]['context']
    session.conn.evaluate(context, f"""(() => {{
        const a = document.createElement('a');
        a.id = 'dl';
        a.href = '/swatch.png';
        a.download = '{SWATCH_NAME}';
        a.textContent = 'Download swatch';
        a.style = 'position:fixed;inset:0;display:block;background:#1e2026;color:#e5e7eb;text-decoration:none';
        document.body.innerHTML = '';
        document.body.append(a);
        return true;
    }})()""")
    time.sleep(0.15)

    # Trigger HTML <a download> via a real pointer click inside the content area.
    session.click_xy(700, 400)

    dl = wait_for(
        lambda: (d := find_download(session, name=SWATCH_NAME)) and d.get('status') == 'Finished' and d,
        15,
    )
    dl_id = dl['id']
    dl_path = Path(dl['path']).resolve()
    assert dl_path.is_relative_to(session.downloads_dir.resolve()), (dl_path, session.downloads_dir)
    assert dl_path.is_file(), f'Downloaded file missing: {dl_path}'

    before = Image.open(session.shot('before-panel', 0.2)).convert('RGB')
    assert count_swatch_pixels(before) == 0, 'Swatch color unexpectedly present before opening downloads panel'

    # Open Rune downloads panel via Ctrl+J.
    session.shortcut('j')

    dl_with_thumb = wait_for(
        lambda: (d := find_download(session, dl_id=dl_id)) and d.get('thumbnailKey') and d,
        15,
    )
    tkey = dl_with_thumb['thumbnailKey']
    assert tkey == f'download-thumb:{dl_id}', (tkey, dl_with_thumb)

    panel = Image.open(session.shot('downloads-panel', 0.4)).convert('RGB')
    panel.crop(PANEL_BOX).save(session.out / 'downloads-panel-crop.png')
    assert ImageChops.difference(before.crop(PANEL_BOX), panel.crop(PANEL_BOX)).getbbox(), 'Downloads panel did not paint'
    swatch_px = count_swatch_pixels(panel)
    assert swatch_px >= 200, f'Expected thumbnail pixels in downloads panel, found {swatch_px}'

    swatch = panel.crop(PANEL_BOX)
    rows = [y for y in range(swatch.height) if count_swatch_pixels(swatch, (0, y, swatch.width, y + 1)) > 10]
    row_y = PANEL_BOX[1] + rows[len(rows) // 2]
    check_file_drag(session, dl_path, row_y)
    assert not session.opened.exists(), 'Dragging a download must not also activate it'
    for offset, expected in ((32, dl_path), (64, dl_path.parent)):
        session.shortcut('j')
        time.sleep(0.25)
        session.click_xy(1150, row_y)
        session.click_xy(1090, row_y + offset)
        wait_for(lambda: session.opened.exists() and session.opened.read_text() == str(expected), 4)
        session.opened.unlink()
    session.shortcut('j')
    time.sleep(0.25)
    session.click_xy(1150, row_y)
    session.shot('finished-menu')
    session.click_xy(1090, row_y + 96)  # Remove from list, preserving the file.

    wait_for(lambda: find_download(session, dl_id=dl_id) is None, 10)
    assert session.snap().get('downloads', []) == [], session.snap().get('downloads')

    after_remove = Image.open(session.shot('after-remove', 0.35)).convert('RGB')
    after_remove.crop(PANEL_BOX).save(session.out / 'after-remove-crop.png')
    after_px = count_swatch_pixels(after_remove)
    assert after_px == 0, f'Expected thumbnail pixels cleared after removal, found {after_px}'

    session.keys('-k', 'Escape')
    time.sleep(0.2)
    check_incoming(session, context, dl_path)
    print(f'Rune download thumbnail checks passed (key={tkey}, pixels={swatch_px})')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--browser', type=Path, default=engine_build() / 'bin/ladybird')
    parser.add_argument('--out', type=Path, default=ROOT / 'artifacts' / ('rune-thumbnails-' + time.strftime('%Y%m%d-%H%M%S')))
    args = parser.parse_args()

    print(args.out)
    server = ThumbnailFixtureServer()
    try:
        with ThumbnailSession(args.out, args.browser, server.start(), 'rune') as session:
            check(session)
    finally:
        server.stop()


if __name__ == '__main__':
    main()
