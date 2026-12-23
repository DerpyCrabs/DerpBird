#!/usr/bin/env python3
"""Verify unsubmitted addresses survive switching tabs in isolated Wayland."""
import runpy
import time

from build_config import ROOT
from desktop_perf_harness import wait_for

golden = runpy.run_path(str(ROOT / 'scripts/capture-rune-golden.py'))


def check(s):
    def active():
        return next(t for t in s.snap()['tabs'] if t['active'])

    s.cmd(type='shell.set-chrome-layout', scope='window',
          layout=dict(preset='classic', side='left', address='top'))
    original = active()['id']
    for mode in ('keyboard', 'mouse'):
        s.shortcut('t')
        wait_for(lambda: active()['blankNewTab'])
        draft = active()['id']
        url = s.base_url + '/Docs'
        s.keys(url)
        s.shot(mode + '-typed')
        for target, x in [(original, 92), (draft, 300)]:
            if mode == 'keyboard':
                s.shortcut('Tab')
            else:
                s.click_xy(x, 18)
            wait_for(lambda: active()['id'] == target, 3)
        s.shot(mode + '-returned')
        s.shortcut('l')
        s.shot(mode + '-focused')
        s.keys('-k', 'Return')
        wait_for(lambda: (t := active())['url'] == url and t['title'] == 'Docs' and not t['loading'], 4)
        s.shortcut('w')
        wait_for(lambda: active()['id'] == original)


if __name__ == '__main__':
    browser = golden['test_browser'](__doc__)
    server = golden['GoldenFixtureServer']()
    out = ROOT / 'artifacts' / time.strftime('address-draft-%Y%m%d-%H%M%S')
    print(out)
    try:
        with golden['GoldenSession'](out, browser, server.start(), 'rune') as session:
            check(session)
    finally:
        server.stop()
