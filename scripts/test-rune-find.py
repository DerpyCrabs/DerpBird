#!/usr/bin/env python3
"""Exercise selection, editing and per-tab find state on a private Wayland seat."""
import argparse
from pathlib import Path
import runpy
import time

from build_config import ROOT, engine_build
from desktop_perf_harness import wait_for

golden = runpy.run_path(str(ROOT / 'scripts/capture-rune-golden.py'))


def check(session):
    def bar():
        return session.snap().get('findInPage') or {}

    def matching(query, count):
        current = bar()
        return current.get('query') == query and current.get('totalMatchCount') == count

    def close():
        session.keys('-k', 'Escape')
        wait_for(lambda: not bar().get('open'), 3)

    original = session.snap()['tabs'][0]
    ctx = original['context']
    assert session.conn.evaluate(ctx, """(() => {
        document.body.innerHTML = '<p id="word">Север 🌙</p><p>Север 🌙</p><p>North North north</p>';
        const range = document.createRange();
        range.selectNodeContents(document.getElementById('word'));
        getSelection().removeAllRanges();
        getSelection().addRange(range);
        return getSelection().toString();
    })()""") == 'Север 🌙'
    session.shortcut('f')
    session.shot('selected')
    wait_for(lambda: matching('Север 🌙', 2), 3)
    session.keys('North')
    wait_for(lambda: matching('North', 3), 3)
    before = bar()['currentMatchIndex']
    session.keys('-k', 'F3')
    wait_for(lambda: bar()['currentMatchIndex'] != before, 3)
    session.shortcut('F3', 'shift')
    wait_for(lambda: bar()['currentMatchIndex'] == before, 3)
    close()
    session.keys('-k', 'F3')
    wait_for(lambda: matching('North', 3), 3)
    session.shot('reopened')
    # A page may consume Escape. Only an unhandled key dismisses this search.
    session.click_xy(650, 400)
    session.conn.evaluate(ctx, """(() => {
        window.escapes = 0;
        document.addEventListener('keydown', e => {
            if (e.key === 'Escape' && ++window.escapes === 1) e.preventDefault();
        });
        return true;
    })()""")
    session.keys('-k', 'Escape')
    wait_for(lambda: session.conn.evaluate(ctx, 'window.escapes') == 1, 3)
    assert bar().get('open')
    session.keys('-k', 'Escape')
    wait_for(lambda: session.conn.evaluate(ctx, 'window.escapes') == 2, 3)
    wait_for(lambda: not bar().get('open'), 3)
    session.keys('-k', 'F3')
    wait_for(lambda: matching('North', 3), 3)
    session.cmd(type='tab.create', url=session.base_url + '/Release')
    wait_for(lambda: len(session.snap()['tabs']) == 2 and session.snap()['tabs'][1]['title'] == 'Release', 5)
    assert not bar().get('open')
    session.shortcut('f')
    wait_for(lambda: bar().get('open'), 3)
    assert not bar().get('query')
    session.keys('Release')
    wait_for(lambda: bar().get('query') == 'Release', 3)
    session.cmd(type='tab.activate', tabId=original['id'])
    wait_for(lambda: matching('North', 3), 3)
    session.shot('restored')
    session.shortcut('f')
    session.keys('Other')
    wait_for(lambda: matching('Other', 0), 3)
    session.shortcut('a')
    session.keys('-k', 'BackSpace')
    wait_for(lambda: bar().get('query') == '' and not bar().get('totalMatchCount'), 3)
    close()
    print('Find selection, typing, next/previous, reopen, tab isolation and clear passed')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--browser', type=Path, default=engine_build() / 'bin/ladybird')
    args = parser.parse_args()
    out = ROOT / 'artifacts' / ('rune-find-' + time.strftime('%Y%m%d-%H%M%S'))
    print(out)
    server = golden['GoldenFixtureServer']()
    try:
        with golden['GoldenSession'](out, args.browser.resolve(), server.start(), 'rune') as session:
            check(session)
    finally:
        server.stop()
