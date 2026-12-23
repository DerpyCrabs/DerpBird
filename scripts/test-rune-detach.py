#!/usr/bin/env python3
"""Drag real tabs onto the page or desktop and cancel without changing the session."""
import runpy
import subprocess
import time

from build_config import ROOT
from desktop_perf_harness import wait_for

golden = runpy.run_path(str(ROOT / 'scripts/capture-rune-golden.py'))


def check(session, desktop):
    sock = next(session.runtime.glob('sway-ipc.*.sock'))
    def sway(command):
        subprocess.run(['swaymsg', '-s', str(sock), command], env=session.env, check=True, stdout=subprocess.DEVNULL)

    sway('seat seat0 hide_cursor 0')
    session.cmd(type='shell.set-chrome-layout', scope='window',
                layout={'preset': 'sidebar', 'side': 'left', 'address': 'top'})
    original = session.win_id()
    session.cmd(type='tab.create', url=session.base_url + '/Checklist')
    tabs = wait_for(lambda: [t for t in session.snap()['tabs'] if t['title'] == 'Checklist' and not t['loading']], 5)
    tab = tabs[0]
    ctx = tab['context']
    session.conn.evaluate(ctx, 'window.unsavedDraft = 42')
    if desktop:
        sway('floating enable, resize set 880 620, move position 0 0')
        wait_for(lambda: session.conn.evaluate(ctx, 'innerWidth <= 880'), 3)
    target = (1120, 360) if desktop else (700, 400)
    session.shot('initial', .6)
    for cancel in (True, False):
        session.pointer.move(95, 97)
        time.sleep(.1)
        session.pointer.button(True)
        try:
            for i in range(1, 13):
                session.pointer.move(95 + (target[0] - 95) * i / 12, 97 + (target[1] - 97) * i / 12)
                time.sleep(.03)
            session.shot('before-cancel' if cancel else 'preview')
            if cancel:
                session.keys('-k', 'Escape')
                time.sleep(.2)
        finally:
            session.pointer.button(False)
        time.sleep(.4)
        if cancel:
            assert len(session.windows()) == 1
            assert [t['title'] for t in session.snap()['tabs']] == ['Notes', 'Checklist']
            assert not session.snap()['splits']
    session.shot('released')
    detached = wait_for(lambda: next((w for w in session.windows() if w['windowId'] != original), None), 3)
    assert [t['id'] for t in detached['tabs']] == [tab['id']]
    assert session.conn.evaluate(ctx, 'window.unsavedDraft') == 42
    print('Tab detach and cancel passed', 'desktop' if desktop else 'page')


if __name__ == '__main__':
    browser = golden['test_browser'](__doc__)
    out = ROOT / 'artifacts' / ('rune-detach-' + time.strftime('%Y%m%d-%H%M%S'))
    print(out)
    server = golden['GoldenFixtureServer']()
    try:
        base = server.start()
        for desktop in (False, True):
            with golden['GoldenSession'](out / ('desktop' if desktop else 'page'), browser, base, 'rune') as session:
                check(session, desktop)
    finally:
        server.stop()
