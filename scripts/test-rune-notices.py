#!/usr/bin/env python3
"""Check that Hub notices reserve space and disappear on a real button click."""
import argparse
from pathlib import Path
import re
import runpy
import socket
import time

from PIL import Image

from build_config import ROOT, engine_build
from desktop_perf_harness import wait_for

golden = runpy.run_path(str(ROOT / 'scripts/capture-rune-golden.py'))


def paint(session, name, color):
    context = session.snap()['tabs'][0]['context']
    session.conn.evaluate(context, f"""(() => {{
        document.body.innerHTML = '<div style="position:fixed;inset:0;background:#{color}"></div>';
        return true;
    }})()""")
    img = Image.open(session.shot(name)).convert('RGB')
    for point in [(112, 211), (760, 500), (1100, 789)]:
        assert img.getpixel(point) == tuple(bytes.fromhex(color)), (name, point, img.getpixel(point))


def check_gpu_surfaces(session):
    # Check the browser process too, since ldd cannot see dlopen dependencies.
    maps = Path(f'/proc/{session.browser.pid}/maps').read_text()
    assert '/libvulkan.so' in maps
    assert not re.search(r'/lib(?:Qt[56]|pixman-)', maps)

    # Only count imported buffers actually committed on independent surfaces.
    # The root pixel and mouse cursor are unrelated SHM buffers.
    imports = {}
    pending = {}
    committed = {}
    for line in (session.out / 'browser.log').read_text(errors='replace').splitlines():
        if match := re.search(r'linux_buffer_params_v1#\d+\.created\(new id (wl_buffer#\d+)\)', line):
            imports[match[1]] = 'page'
        elif match := re.search(r'linux_buffer_params_v1#\d+\.create_immed\(new id (wl_buffer#\d+), 1280, 800,', line):
            imports[match[1]] = 'chrome'
        elif match := re.search(r'(wl_buffer#\d+)\.destroy\(', line):
            imports.pop(match[1], None)
        elif match := re.search(r'(wl_surface#\d+)\.attach\(([^,]+),', line):
            pending[match[1]] = imports.get(match[2])
        elif match := re.search(r'(wl_surface#\d+)\.commit\(', line):
            if match[1] in pending:
                committed[match[1]] = pending.pop(match[1])
    assert {'page', 'chrome'} <= set(committed.values()), committed
    print('Vulkan loaded, no Qt or pixman, separate DMA-BUF surfaces', committed)


class TraceSession(golden['GoldenSession']):
    def launch_browser(self, log, *urls):
        self.env['WAYLAND_DEBUG'] = 'client'
        try:
            super().launch_browser(log, *urls)
        finally:
            del self.env['WAYLAND_DEBUG']


class NoticeSession(TraceSession):
    def launch_browser(self, log, *urls):
        with socket.socket() as sock:
            sock.bind(('127.0.0.1', 0))
            self.port = sock.getsockname()[1]
        super().launch_browser(log, f'--devtools={self.port}', '--force-cpu-painting', *urls)


def check(session):
    context = session.snap()['tabs'][0]['context']

    def height():
        return session.conn.evaluate(context, 'window.innerHeight')

    def info():
        return session.snap()['windowInfo']

    paint(session, 'both', '2b6359')
    assert info()['remotePort'] == session.port and info()['cpuNotice'], info()
    original = height()
    session.click_xy(1220, 102)
    wait_for(lambda: 'remotePort' not in info() and height() == original + 48, 5)
    assert info()['cpuNotice']
    paint(session, 'cpu', '314975')
    session.click_xy(1220, 102)
    wait_for(lambda: not info()['cpuNotice'] and height() == original + 96, 5)
    paint(session, 'dismissed', '41226f')
    session.keys('-k', 'F12')
    wait_for(lambda: session.conn.evaluate(context, 'window.innerWidth') < 1200, 5)
    assert 'remotePort' not in info() and not info()['cpuNotice']
    session.shot('local-inspector')
    print('Remote disable, CPU notice dismissal, viewport restoration and local inspector passed')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--browser', type=Path, default=engine_build() / 'bin/ladybird')
    args = parser.parse_args()
    out = ROOT / 'artifacts' / ('rune-notices-' + time.strftime('%Y%m%d-%H%M%S'))
    print(out)
    server = golden['GoldenFixtureServer']()
    try:
        base = server.start()
        with TraceSession(out / 'normal', args.browser.resolve(), base, 'rune') as session:
            assert not session.snap()['windowInfo']['cpuNotice']
            paint(session, 'gpu', '2b6359')
            check_gpu_surfaces(session)
        with NoticeSession(out, args.browser.resolve(), base, 'rune') as session:
            check(session)
    finally:
        server.stop()
