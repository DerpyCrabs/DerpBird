#!/usr/bin/env python3
"""Check that private site overrides follow the lifetime of the private session."""
import argparse
from pathlib import Path
import runpy
import time

from build_config import ROOT, engine_build
from desktop_perf_harness import wait_for

golden = runpy.run_path(str(ROOT / 'scripts/capture-rune-golden.py'))


class SiteSession(golden['GoldenSession']):
    width = 1920


def check(session):
    regular = session.win_id()

    def window(wid):
        return next((w for w in session.windows() if w['windowId'] == wid), None)

    def send(wid, action):
        session.conn.request('derpbird.request', windowId=wid, payload={'type': 'command', 'command': {'type': action}})

    def private():
        existing = {w['windowId'] for w in session.windows()}
        session.cmd(type='window.new', url=session.base_url + '/Notes', private=True)
        return wait_for(lambda: next((w['windowId'] for w in session.windows() if w['private']
                        and w['windowId'] not in existing and w['tabs'][0]['title'] == 'Notes'), None), 8)

    def settings(wid):
        send(wid, 'tab.site-settings')
        wait_for(lambda: (window(wid).get('dialog') or {}).get('kind') == 'site-settings', 4)

    def dark(wid):
        rows = (window(wid).get('dialog') or {}).get('rows', [])
        return next((row['value'] for row in rows if row['key'] == 'force-dark'), None)

    first = private()
    settings(first)
    assert dark(first) == 'Off'
    session.shot('first')
    session.click_xy(1335, 365)
    wait_for(lambda: dark(first) == 'On', 3)
    second = private()
    settings(second)
    settings(regular)
    session.shot('shared')
    assert dark(second) == 'On' and dark(regular) == 'Off', [dark(wid) for wid in (regular, first, second)]
    # The second window resets the override while the first dialog stays open.
    session.click_xy(1776, 425)
    wait_for(lambda: dark(second) == dark(first) == 'Off', 3)
    session.shot('reset')
    session.click_xy(1495, 365)
    wait_for(lambda: dark(second) == dark(first) == 'On', 3)
    assert dark(regular) == 'Off'
    for wid in (first, second):
        send(wid, 'window.close')
        wait_for(lambda: window(wid) is None, 5)
    fresh = private()
    settings(fresh)
    session.shot('fresh')
    assert dark(fresh) == dark(regular) == 'Off'
    print('Private override shared between windows, isolated from regular mode and cleared on last close')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--browser', type=Path, default=engine_build() / 'bin/ladybird')
    args = parser.parse_args()
    out = ROOT / 'artifacts' / ('rune-private-site-' + time.strftime('%Y%m%d-%H%M%S'))
    print(out)
    server = golden['GoldenFixtureServer']()
    try:
        with SiteSession(out, args.browser.resolve(), server.start(), 'rune') as session:
            check(session)
    finally:
        server.stop()
