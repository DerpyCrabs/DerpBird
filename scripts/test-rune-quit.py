#!/usr/bin/env python3
"""Check Ctrl+Q beforeunload confirmation and multi-window restore in Rune."""
import argparse
from pathlib import Path
import runpy
import time

from build_config import ROOT, engine_build
from desktop_perf_harness import wait_for

golden = runpy.run_path(str(ROOT / 'scripts/capture-rune-golden.py'))


def check(session):
    def window_state(window_id):
        return next((w for w in session.windows() if w['windowId'] == window_id), None)

    def dialog_kind(window_id):
        return ((window_state(window_id) or {}).get('dialog') or {}).get('kind')

    guarded_id = session.win_id()
    guarded_ctx = wait_for(lambda: next(
        (t['context'] for t in session.snap()['tabs'] if t['title'] == 'Notes' and not t['loading']),
        None,
    ), 5)
    session.click_xy(840, 540)
    wait_for(lambda: session.conn.evaluate(guarded_ctx, 'navigator.userActivation.hasBeenActive'), 4)
    assert session.conn.evaluate(guarded_ctx, """(window.onbeforeunload = event => {
        event.preventDefault(); event.returnValue = true
    }, true)""")

    session.cmd(type='window.new', url=session.base_url + '/Release', private=False)
    windows = wait_for(lambda: session.windows() if len(session.windows()) == 2 else None, 5)
    assert not any(w['private'] for w in windows)
    active_id = next(w['windowId'] for w in windows if w['windowId'] != guarded_id)
    active_ctx = wait_for(lambda: next(
        (t['context'] for t in (window_state(active_id) or {}).get('tabs', [])
         if t['title'] == 'Release' and not t['loading']),
        None,
    ), 5)
    wait_for(lambda: session.conn.evaluate(active_ctx, 'document.hasFocus()'), 5)
    assert not session.conn.evaluate(guarded_ctx, 'document.hasFocus()')

    session.shortcut('q')
    wait_for(lambda: dialog_kind(guarded_id) == 'window-close', 5)
    assert not dialog_kind(active_id)
    session.shot('quit-prompt')
    session.keys('-k', 'Escape')
    wait_for(lambda: not dialog_kind(guarded_id), 4)
    assert session.browser.poll() is None
    assert len(session.windows()) == 2

    session.shortcut('q')
    wait_for(lambda: dialog_kind(guarded_id) == 'window-close', 5)
    session.shot('confirm-quit')
    # The compositor can leave focus on the initiating window.
    # Accept on the guarded window itself (left tile of the isolated Sway seat).
    session.click_xy(470, 455)
    assert session.browser.wait(timeout=10) == 0
    assert not list(session.runtime.glob('derpbird-automation-*.sock'))
    session.conn.close()
    session.conn = None

    session.launch_browser('restore-after-quit.log')
    wait_for(lambda: len(session.windows()) == 2, 6)

    def restored_windows():
        return sorted(
            sorted(tab['title'] for tab in win['tabs'] if tab['url'].startswith(session.base_url))
            for win in session.windows()
        )

    wait_for(lambda: restored_windows() == [['Notes'], ['Release']], 6)
    assert not any(w['private'] for w in session.windows())
    print('Rune quit checks passed')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--browser', type=Path, default=engine_build() / 'bin/ladybird')
    args = parser.parse_args()
    server = golden['GoldenFixtureServer']()
    out = ROOT / 'artifacts' / ('rune-quit-' + time.strftime('%Y%m%d-%H%M%S'))
    try:
        with golden['GoldenSession'](out, args.browser, server.start(), 'rune', restore=True) as session:
            check(session)
    finally:
        server.stop()
