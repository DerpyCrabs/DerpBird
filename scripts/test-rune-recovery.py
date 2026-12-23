#!/usr/bin/env python3
"""Crash only the renderer of a disposable Wayland browser and reload it."""
import argparse
import os
from pathlib import Path
import runpy
import signal
import time

from PIL import Image, ImageChops

from build_config import ROOT, engine_build
from desktop_perf_harness import wait_for

golden = runpy.run_path(str(ROOT / 'scripts/capture-rune-golden.py'))


def descendants(pid):
    for file in Path(f'/proc/{pid}/task').glob('*/children'):
        try:
            children = file.read_text().split()
        except FileNotFoundError:
            continue
        for child in children:
            yield int(child)
            yield from descendants(child)


def check(session, report=False):
    assert session.profile.parent == Path(session.temp.name)
    original = session.snap()['tabs'][0]
    assert original['url'] == session.base_url + '/Notes'
    renderer = Path(f'/proc/{session.browser.pid}/exe').readlink().parent.parent / 'libexec/ladybird-render'
    assert renderer.is_file()
    # A spare renderer can exist alongside the page process. Limit the test
    # to the initial tree and hold a pidfd across the ownership checks.
    for pid in list(descendants(session.browser.pid)):
        try:
            fd = os.pidfd_open(pid)
        except ProcessLookupError:
            continue
        try:
            if Path(f'/proc/{pid}/exe').readlink() != renderer:
                continue
            # The single-threaded zygote uses the same executable as the renderer.
            if len(list(Path(f'/proc/{pid}/task').iterdir())) <= 1:
                continue
            assert session.browser.poll() is None and pid in descendants(session.browser.pid)
            signal.pidfd_send_signal(fd, signal.SIGABRT if report else signal.SIGKILL)
        finally:
            os.close(fd)
        time.sleep(.8)
        if session.snap()['tabs'][0]['crashed']:
            break
    wait_for(lambda: session.snap()['tabs'][0]['crashed'], 4)
    session.shot('stopped')
    if report:
        wait_for(lambda: session.snap()['tabs'][0].get('hasCrashReport'), 6)
        session.click_xy(575, 474)
        def card(name):
            path = session.shot(name, .45)
            return Image.open(path).convert('RGB').crop((400, 180, 880, 620))
        review = card('review')
        assert not session.snap().get('dialog'), 'Report must stay local'
        session.keys('Synthetic notes')
        session.keys('-k', 'Return')
        session.keys('Line two')
        session.click_xy(440, 480)
        edited = card('edited')
        assert ImageChops.difference(review, edited).getbbox()
        assert not session.snap().get('dialog'), 'Review draft must stay local'
        session.click_xy(480, 550)
        details = card('report-details')
        assert ImageChops.difference(review, details).getbbox(), 'Details did not open'
        session.keys('-k', 'Escape')
        again = card('review-return')
        # Ignore focus rings, caret blink and pointer hover in the footer.
        for box in [(50, 180, 400, 220), (50, 312, 400, 340)]:
            assert not ImageChops.difference(edited.crop(box), again.crop(box)).getbbox(), 'Lost draft'
        session.keys('-k', 'Escape')
        time.sleep(.4)
        assert session.snap()['tabs'][0].get('hasCrashReport')
        session.click_xy(575, 474)
        card('reopen')
        session.click_xy(680, 528)
        wait_for(lambda: not session.snap()['tabs'][0].get('hasCrashReport'), 4)
        session.shot('declined')
    session.click_xy(455, 474)
    wait_for(lambda: not session.snap()['tabs'][0]['crashed'], 6)
    restored = session.snap()['tabs'][0]
    assert restored['id'] == original['id'] and restored['url'] == original['url']
    wait_for(lambda: session.conn.evaluate(restored['context'], "document.title === 'Notes'"), 5)
    session.shot('reloaded')
    print('Renderer recovery passed')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--browser', type=Path, default=engine_build() / 'bin/ladybird')
    parser.add_argument('--report', action='store_true')
    args = parser.parse_args()
    out = ROOT / 'artifacts' / ('rune-recovery-' + time.strftime('%Y%m%d-%H%M%S'))
    print(out)
    server = golden['GoldenFixtureServer']()
    try:
        with golden['GoldenSession'](out, args.browser.resolve(), server.start(), 'rune') as session:
            check(session, args.report)
    finally:
        server.stop()
