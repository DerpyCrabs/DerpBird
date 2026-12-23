#!/usr/bin/env python3
"""Verify console recovery and completion against a live document in isolated Sway."""
import runpy
import time

from build_config import ROOT
from desktop_perf_harness import wait_for

golden = runpy.run_path(str(ROOT / 'scripts/capture-rune-golden.py'))


def check(session):
    tab = wait_for(lambda: next((t for t in session.snap()['tabs']
                                 if t['title'] == 'Notes' and not t['loading']), None), 5)
    session.cmd(type='tab.inspect', tabId=tab['id'])
    time.sleep(.8)
    session.click_xy(918, 96)
    time.sleep(.2)
    session.click_xy(960, 781)
    session.keys('window.')
    session.shot('window')
    session.keys('-k', 'Return')
    time.sleep(.35)
    session.keys('console.log(window)', '-k', 'Return')
    time.sleep(.35)
    session.keys('window.runeExampleProperty="Completed";window.runeExampleSecond="Second"', '-k', 'Return')
    session.shot('after-error')
    session.keys('document.title=window.runeExam')
    session.shot('matches')
    session.keys('-k', 'Down', '-k', 'Tab')
    session.shot('accepted')
    session.keys('-k', 'Return')
    session.shot('result')
    wait_for(lambda: any(t['title'] == 'Second' for t in session.snap()['tabs']), 3)
    session.keys('document.title=window.runeExampleP')
    session.shot('single-match')
    session.click_xy(884, 749)
    session.keys('-k', 'Return')
    session.shot('clicked')
    wait_for(lambda: any(t['title'] == 'Completed' for t in session.snap()['tabs']), 3)
    print('Console recovery, live properties, keyboard and mouse completion passed')


if __name__ == '__main__':
    browser = golden['test_browser'](__doc__)
    server = golden['GoldenFixtureServer']()
    out = ROOT / 'artifacts' / ('rune-console-' + time.strftime('%Y%m%d-%H%M%S'))
    print(out)
    try:
        with golden['GoldenSession'](out, browser, server.start(), 'rune') as session:
            check(session)
    finally:
        server.stop()
