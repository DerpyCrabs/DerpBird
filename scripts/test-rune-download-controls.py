#!/usr/bin/env python3
"""Exercise Rune download Pause, Resume (HTTP Range), Cancel, Retry and Clear controls on isolated Sway."""
import argparse
import hashlib
import io
import re
import runpy
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

from PIL import Image

from build_config import ROOT, engine_build
from desktop_perf_harness import wait_for

thumbnails = runpy.run_path(str(ROOT / 'scripts/test-rune-thumbnails.py'))
ThumbnailSession = thumbnails['ThumbnailSession']
find_download = thumbnails['find_download']

RESUME_NAME = 'slow-resume.bin'
CANCEL_NAME = 'slow-cancel.bin'
QUIT_NAME = 'slow-quit.bin'
PAYLOAD_SIZE = 768 * 1024
CHUNK_SIZE = 8 * 1024
CHUNK_DELAY = 0.08
LAST_MODIFIED = 'Wed, 21 Oct 2015 07:28:00 GMT'

# First download row `. . .` button in 1280x800 sidebar-left / top-address layout.
MENU_BTN_X = 1148
MENU_BTN_Y = 114

# Action menu geometry anchored from the `. . .` pointer click:
# width=164px, left=1008, top=pointer_y+10, first item=pointer_y+32, second item=pointer_y+64.
MENU_WIDTH = 164
MENU_LEFT = 1008
MENU_TOP = MENU_BTN_Y + 10
MENU_ITEM_X = MENU_LEFT + MENU_WIDTH // 2
MENU_ITEM_1_Y = MENU_BTN_Y + 32
MENU_ITEM_2_Y = MENU_BTN_Y + 64

RANGE_RE = re.compile(r'^bytes=(\d*)-(\d*)$')


def build_payload(size: int, seed: bytes) -> bytes:
    """Build a deterministic non-repeating payload so any Range offset error fails comparison."""
    out = bytearray()
    counter = 0
    while len(out) < size:
        out.extend(hashlib.blake2b(seed + counter.to_bytes(4, 'big'), digest_size=64).digest())
        counter += 1
    return bytes(out[:size])


def parse_byte_range(header: str, total: int):
    match = RANGE_RE.match(header.strip())
    if not match:
        return None
    start_s, end_s = match.groups()
    if not start_s and not end_s:
        return None
    if not start_s:
        suffix = int(end_s)
        if suffix <= 0:
            return None
        start = max(0, total - suffix)
        end = total - 1
    else:
        start = int(start_s)
        end = int(end_s) if end_s else total - 1
        if start >= total or end < start:
            return None
        end = min(end, total - 1)
    return start, end


class SlowRangeFixtureServer:
    def __init__(self, payload_size: int = PAYLOAD_SIZE, chunk_size: int = CHUNK_SIZE, chunk_delay: float = CHUNK_DELAY):
        self.payloads = {
            RESUME_NAME: build_payload(payload_size, b'derpbird-rune-resume-v1'),
            CANCEL_NAME: build_payload(payload_size, b'derpbird-rune-cancel-v1'),
            QUIT_NAME: build_payload(payload_size, b'derpbird-rune-quit-v1'),
        }
        self.etags = {
            name: f'"{hashlib.sha256(data).hexdigest()[:16]}"'
            for name, data in self.payloads.items()
        }
        self.chunk_size = chunk_size
        self.chunk_delay = chunk_delay
        fav = io.BytesIO()
        Image.new('RGB', (16, 16), '#68b9ff').save(fav, format='PNG')
        self.favicon_png = fav.getvalue()
        self.lock = threading.Lock()
        self.requests = []
        self.stop_event = threading.Event()
        self.server = None
        self.port = 0

    def requests_for(self, filename: str):
        with self.lock:
            return [dict(r) for r in self.requests if r['filename'] == filename]

    def _record(self, entry: dict):
        with self.lock:
            self.requests.append(entry)
        return entry

    def start(self):
        fixture = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = 'HTTP/1.1'

            def _serve_file(self, filename: str, send_body: bool):
                data = fixture.payloads[filename]
                etag = fixture.etags[filename]
                total = len(data)
                range_header = self.headers.get('Range')
                if_range = self.headers.get('If-Range')

                use_range = bool(range_header)
                if use_range and if_range and if_range.strip() not in (etag, LAST_MODIFIED):
                    use_range = False

                start, end = 0, total - 1
                status = 200
                if use_range:
                    parsed = parse_byte_range(range_header, total)
                    if parsed is None:
                        self.send_response(416)
                        self.send_header('Content-Range', f'bytes */{total}')
                        self.send_header('Content-Length', '0')
                        self.send_header('Connection', 'close')
                        self.end_headers()
                        fixture._record({
                            'method': self.command,
                            'filename': filename,
                            'range': range_header,
                            'status': 416,
                            'start': None,
                            'end': None,
                            'bytes_sent': 0,
                        })
                        return
                    start, end = parsed
                    status = 206

                length = end - start + 1
                record = fixture._record({
                    'method': self.command,
                    'filename': filename,
                    'range': range_header,
                    'status': status,
                    'start': start,
                    'end': end,
                    'bytes_sent': 0,
                })

                self.send_response(status)
                self.send_header('Content-Type', 'application/octet-stream')
                self.send_header('Content-Disposition', f'attachment; filename="{filename}"')
                self.send_header('Accept-Ranges', 'bytes')
                self.send_header('ETag', etag)
                self.send_header('Last-Modified', LAST_MODIFIED)
                self.send_header('Cache-Control', 'no-store')
                if status == 206:
                    self.send_header('Content-Range', f'bytes {start}-{end}/{total}')
                self.send_header('Content-Length', str(length))
                self.send_header('Connection', 'close')
                self.end_headers()

                if not send_body:
                    return

                offset = start
                sent = 0
                try:
                    while offset <= end and not fixture.stop_event.is_set():
                        chunk_end = min(offset + fixture.chunk_size, end + 1)
                        self.wfile.write(data[offset:chunk_end])
                        self.wfile.flush()
                        written = chunk_end - offset
                        offset = chunk_end
                        sent += written
                        with fixture.lock:
                            record['bytes_sent'] = sent
                        if offset <= end:
                            fixture.stop_event.wait(fixture.chunk_delay)
                except (BrokenPipeError, ConnectionResetError, OSError):
                    pass

            def do_HEAD(self):
                path = self.path.split('?')[0]
                if path.startswith('/files/') and path[7:] in fixture.payloads:
                    self._serve_file(path[7:], send_body=False)
                    return
                self.send_response(200)
                self.send_header('Content-Length', '0')
                self.send_header('Connection', 'close')
                self.end_headers()

            def do_GET(self):
                path = self.path.split('?')[0]
                if path == '/favicon.ico':
                    self.send_response(200)
                    self.send_header('Content-Type', 'image/png')
                    self.send_header('Content-Length', str(len(fixture.favicon_png)))
                    self.send_header('Connection', 'close')
                    self.end_headers()
                    self.wfile.write(fixture.favicon_png)
                    return
                if path.startswith('/files/') and path[7:] in fixture.payloads:
                    self._serve_file(path[7:], send_body=True)
                    return
                html = (
                    '<!doctype html><html><head><meta charset="utf-8"><title>Download Controls</title>'
                    '<link rel="icon" href="/favicon.ico">'
                    '<style>html,body{margin:0;height:100%;background:#1e2026;color:#e5e7eb;'
                    'font:16px/1.4 sans-serif}</style>'
                    '</head><body><p>Download controls fixture ready.</p></body></html>'
                ).encode()
                self.send_response(200)
                self.send_header('Content-Type', 'text/html; charset=utf-8')
                self.send_header('Content-Length', str(len(html)))
                self.send_header('Connection', 'close')
                self.end_headers()
                self.wfile.write(html)

            def log_message(self, *_):
                pass

        self.server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        self.port = self.server.server_port
        Thread(target=self.server.serve_forever, daemon=True).start()
        return f'http://127.0.0.1:{self.port}'

    def stop(self):
        self.stop_event.set()
        if self.server:
            self.server.shutdown()
            self.server.server_close()


def trigger_download(session, filename: str, *, resumable=True):
    # A navigation with Content-Disposition permits follow-up range requests.
    # An HTML download attribute hands off a response that cannot be resumed.
    context = session.snap()['tabs'][0]['context']
    session.conn.evaluate(context, f"""(() => {{
        const a = document.createElement('a');
        a.id = 'dl';
        if ({int(not resumable)}) a.download = '{filename}';
        a.href = '/files/{filename}';
        a.textContent = 'Download {filename}';
        a.style = 'position:fixed;inset:0;display:block;background:#1e2026;color:#e5e7eb;text-decoration:none';
        document.body.innerHTML = '';
        document.body.append(a);
        return true;
    }})()""")
    time.sleep(0.15)
    session.click_xy(700, 400)


def check(session, server: SlowRangeFixtureServer):
    session.cmd(type='shell.set-chrome-layout', layout={'preset': 'sidebar', 'side': 'left', 'address': 'top'}, scope='global')
    time.sleep(0.35)
    assert session.snap().get('downloads', []) == [], session.snap().get('downloads')

    # 1. Start slow Range-capable download and verify Pause -> Resume -> byte-exact completion.
    trigger_download(session, RESUME_NAME)
    dl1 = wait_for(
        lambda: (d := find_download(session, name=RESUME_NAME))
        and d.get('status') == 'Downloading'
        and d.get('received', 0) > 0
        and d,
        15,
    )
    dl1_id = dl1['id']
    assert dl1.get('resumable') is True, f'Expected resumable download for Range fixture: {dl1}'

    # Open Rune downloads panel via real user input Ctrl+J.
    session.shortcut('j')
    session.shot('downloads-panel-active', 0.2)

    # Open first download `. . .` menu and click first entry (Pause).
    session.click_xy(MENU_BTN_X, MENU_BTN_Y)
    session.shot('downloads-menu-pause', 0.1)
    session.click_xy(MENU_ITEM_X, MENU_ITEM_1_Y)

    dl1_paused = wait_for(
        lambda: (d := find_download(session, dl_id=dl1_id)) and d.get('status') == 'Paused' and d,
        10,
    )
    paused_received = dl1_paused.get('received', 0)
    assert 0 < paused_received < PAYLOAD_SIZE, f'Unexpected paused byte count: {dl1_paused}'
    session.shot('downloads-paused', 0.15)

    # Confirm download stays paused and stops advancing.
    time.sleep(0.5)
    dl1_still_paused = find_download(session, dl_id=dl1_id)
    assert dl1_still_paused and dl1_still_paused.get('status') == 'Paused', dl1_still_paused
    assert dl1_still_paused.get('received', 0) == paused_received, (paused_received, dl1_still_paused)

    # Open `. . .` menu again and click first entry (Resume).
    session.click_xy(MENU_BTN_X, MENU_BTN_Y)
    session.shot('downloads-menu-resume', 0.1)
    session.click_xy(MENU_ITEM_X, MENU_ITEM_1_Y)

    wait_for(
        lambda: (d := find_download(session, dl_id=dl1_id))
        and d.get('status') in ('Downloading', 'Finished')
        and d,
        10,
    )
    dl1_done = wait_for(
        lambda: (d := find_download(session, dl_id=dl1_id)) and d.get('status') == 'Finished' and d,
        30,
    )
    session.shot('downloads-resumed-finished', 0.15)

    assert dl1_done.get('received') == PAYLOAD_SIZE, dl1_done
    assert dl1_done.get('total') == PAYLOAD_SIZE, dl1_done

    dl1_path = Path(dl1_done['path']).resolve()
    assert dl1_path.is_relative_to(session.downloads_dir.resolve()), (dl1_path, session.downloads_dir)
    assert dl1_path.is_file(), f'Completed download file missing: {dl1_path}'

    expected_bytes = server.payloads[RESUME_NAME]
    actual_bytes = dl1_path.read_bytes()
    assert len(actual_bytes) == len(expected_bytes), (len(actual_bytes), len(expected_bytes))
    assert actual_bytes == expected_bytes, (
        f'Completed bytes mismatch: expected sha256={hashlib.sha256(expected_bytes).hexdigest()} '
        f'actual sha256={hashlib.sha256(actual_bytes).hexdigest()}'
    )

    range_reqs = [r for r in server.requests_for(RESUME_NAME) if r['status'] == 206 and (r['start'] or 0) > 0]
    assert range_reqs, f'Expected HTTP 206 Range resume request for {RESUME_NAME}, saw {server.requests_for(RESUME_NAME)}'

    # Remove finished download and close panel so the next download occupies the first row.
    session.click_xy(MENU_BTN_X, MENU_BTN_Y)
    session.click_xy(MENU_ITEM_X, MENU_BTN_Y + 96)
    wait_for(lambda: find_download(session, dl_id=dl1_id) is None, 10)
    session.keys('-k', 'Escape')
    time.sleep(0.2)

    # 2. Start a second slow download and verify Cancel via second menu entry (y+64).
    trigger_download(session, CANCEL_NAME)
    dl2 = wait_for(
        lambda: (d := find_download(session, name=CANCEL_NAME))
        and d.get('status') == 'Downloading'
        and d.get('received', 0) > 0
        and d,
        15,
    )
    dl2_id = dl2['id']

    session.shortcut('j')
    time.sleep(0.2)
    session.click_xy(MENU_BTN_X, MENU_BTN_Y)
    session.shot('downloads-menu-cancel', 0.1)
    session.click_xy(MENU_ITEM_X, MENU_ITEM_2_Y)

    dl2_canceled = wait_for(
        lambda: (d := find_download(session, dl_id=dl2_id)) and d.get('status') == 'Canceled' and d,
        10,
    )
    canceled_received = dl2_canceled.get('received', 0)
    assert 0 < canceled_received < PAYLOAD_SIZE, f'Unexpected canceled byte count: {dl2_canceled}'
    session.shot('downloads-canceled', 0.15)

    time.sleep(0.4)
    dl2_still_canceled = find_download(session, dl_id=dl2_id)
    assert dl2_still_canceled and dl2_still_canceled.get('status') == 'Canceled', dl2_still_canceled
    assert dl2_still_canceled.get('received', 0) == canceled_received, (canceled_received, dl2_still_canceled)

    assert dl2_still_canceled.get('retryable'), dl2_still_canceled
    session.click_xy(MENU_BTN_X, MENU_BTN_Y)
    session.shot('downloads-menu-retry', 0.1)
    session.click_xy(MENU_ITEM_X, MENU_ITEM_1_Y)
    retried = wait_for(
        lambda: (d := find_download(session, dl_id=dl2_id)) and d.get('status') == 'Finished' and d,
        20,
    )
    retried_path = Path(retried['path']).resolve()
    assert retried_path.is_relative_to(session.downloads_dir.resolve())
    assert retried_path.read_bytes() == server.payloads[CANCEL_NAME]
    session.click_xy(1112, 65)  # Clear finished
    wait_for(lambda: find_download(session, dl_id=dl2_id) is None, 10)
    assert session.snap().get('downloads', []) == [], session.snap().get('downloads')
    session.keys('-k', 'Escape')
    time.sleep(0.2)

    print(
        'Rune download control checks passed '
        f'(paused_at={paused_received}/{PAYLOAD_SIZE}, range_start={range_reqs[0]["start"]}, '
        f'canceled_at={canceled_received}/{PAYLOAD_SIZE})'
    )


def check_quit(session):
    session.cmd(type='shell.set-chrome-layout', layout={'preset': 'sidebar', 'side': 'left', 'address': 'top'}, scope='global')
    time.sleep(.35)
    trigger_download(session, QUIT_NAME, resumable=False)
    def progress():
        item = find_download(session, name=QUIT_NAME)
        return item and item['status'] == 'Downloading' and not item['resumable'] and item['received']

    wait_for(progress, 5)
    assert len(session.snap()['tabs']) == 1
    session.shortcut('w')
    wait_for(lambda: (session.snap().get('dialog') or {}).get('kind') == 'downloads', 3)
    session.keys('-k', 'Escape')
    wait_for(lambda: not session.snap().get('dialog'), 2)
    assert progress() and len(session.snap()['tabs']) == 1
    session.shortcut('q')
    wait_for(lambda: (session.snap().get('dialog') or {}).get('kind') == 'downloads', 3)
    session.shot('confirm-quit')
    before = progress()
    session.keys('-k', 'Escape')
    wait_for(lambda: not session.snap().get('dialog'), 2)
    wait_for(lambda: progress() > before, 2)
    session.click_xy(1258, 20)
    session.shot('quit-menu', .4)
    session.click_xy(1100, 643)
    wait_for(lambda: (session.snap().get('dialog') or {}).get('kind') == 'downloads', 3)
    session.keys('-k', 'Return')
    assert session.browser.wait(timeout=6) == 0
    print('Exit cancellation kept the transfer active and confirmed exit succeeded')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--browser', type=Path, default=engine_build() / 'bin/ladybird')
    parser.add_argument('--out', type=Path, default=ROOT / 'artifacts' / ('rune-download-controls-' + time.strftime('%Y%m%d-%H%M%S')))
    args = parser.parse_args()

    print(args.out)
    server = SlowRangeFixtureServer()
    try:
        with ThumbnailSession(args.out, args.browser, server.start(), 'rune') as session:
            check(session, server)
            check_quit(session)
    finally:
        server.stop()


if __name__ == '__main__':
    main()
