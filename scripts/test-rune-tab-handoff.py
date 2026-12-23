#!/usr/bin/env python3
"""Verify that switching and closing loaded tabs never expose the window background."""
import re
import runpy
import subprocess
import time

from build_config import ROOT
from desktop_perf_harness import wait_for

golden = runpy.run_path(str(ROOT / 'scripts/capture-rune-golden.py'))


class Session(golden['GoldenSession']):
    def launch_browser(self, log, *urls):
        self.env['DERPBIRD_PROFILE'] = str(self.profile)
        self.env['WAYLAND_DEBUG'] = 'client'
        try:
            super().launch_browser(log, *urls)
        finally:
            del self.env['WAYLAND_DEBUG']


def check(session):
    log = session.out / 'browser.log'

    def pixel():
        return subprocess.check_output(
            ['grim', '-t', 'ppm', '-g', '740,400 4x4', '-'], env=session.env, timeout=3
        )[-3:].hex()

    def paint(title, color):
        tab = wait_for(lambda: next((t for t in session.snap()['tabs']
                                     if t['active'] and t['title'] == title and not t['loading']), None), 5)
        session.conn.evaluate(tab['context'], f'document.body.innerHTML="", document.body.style.background="#{color}"')
        wait_for(lambda: pixel() == color, 3)
        # Only page surfaces request presentation feedback in this window.
        surfaces = re.findall(r'wp_presentation#\d+\.feedback\((wl_surface#\d+),', log.read_text(errors='replace'))
        return tab['id'], surfaces[-1], color

    def handoff(old, new, action):
        start = log.stat().st_size
        action()
        samples = []
        for _ in range(20):
            samples.append(pixel())
            if samples[-1] == new[2]:
                break
        assert samples[-1] == new[2] and set(samples) <= {old[2], new[2]}, samples
        # A screen capture can miss a gap shorter than one refresh interval.
        # Check the protocol ordering even when the visible samples look good.
        with log.open('rb') as stream:
            stream.seek(start)
            trace = stream.read().decode(errors='replace')
        before, hide, _ = trace.partition(old[1] + '.attach(nil,')
        _, attach, after = before.partition(new[1] + '.attach(wl_buffer#')
        assert hide and attach and new[1] + '.commit()' in after, f'{old[1]} removed before {new[1]} was ready'

    first = paint('Notes', '22cc66')
    session.cmd(type='tab.create', url=session.base_url + '/Release', private=False)
    second = paint('Release', 'bb2277')
    handoff(second, first, lambda: session.cmd(type='tab.activate', tabId=first[0]))
    handoff(first, second, lambda: session.cmd(type='tab.activate', tabId=second[0]))
    handoff(second, first, lambda: session.shortcut('w'))
    assert [tab['id'] for tab in session.snap()['tabs']] == [first[0]]
    print('Loaded tab switches and Ctrl+W preserved the page surface')


if __name__ == '__main__':
    browser = golden['test_browser'](__doc__)
    out = ROOT / 'artifacts' / ('rune-tab-handoff-' + time.strftime('%Y%m%d-%H%M%S'))
    print(out)
    server = golden['GoldenFixtureServer']()
    try:
        with Session(out, browser, server.start(), 'rune') as session:
            check(session)
    finally:
        server.stop()
