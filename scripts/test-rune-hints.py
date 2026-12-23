#!/usr/bin/env python3
"""Check page hint placement and pointer transparency on a private Sway seat."""
import runpy
import subprocess
import time

from PIL import Image, ImageChops

from build_config import ROOT
from desktop_perf_harness import wait_for

golden = runpy.run_path(str(ROOT / 'scripts/capture-rune-golden.py'))


def check(session):
    # Golden screenshots usually hide the pointer after 100 ms. That sends wl_pointer.leave.
    subprocess.run(['swaymsg', '-s', str(next(session.runtime.glob('sway-ipc.*.sock'))),
                    'seat seat0 hide_cursor 0'], env=session.env, check=True)
    context = session.snap()['tabs'][0]['context']

    def js(code):
        return session.conn.evaluate(context, code)

    def screen():
        return js('[screen.width, screen.height, screen.availWidth, screen.availHeight]')

    assert screen() == [1280, 800, 1280, 800], screen()

    def hint():
        return session.snap().get('pageHint') or {}

    def shot(name):
        return Image.open(session.shot(name, .1)).convert('RGB')

    js("""(() => {
        document.body.innerHTML = `
            <a title="Open the notes archive" href="/Notes/archive"
               style="position:fixed;left:0;bottom:0;width:400px;height:120px;background:#416fb4"
               onclick="event.preventDefault(); window.clicked = true">Archive</a>
            <form style="position:fixed;left:160px;top:120px">
                <input required style="width:220px;height:32px"><button>Submit</button>
            </form>`
        document.querySelector("input").setCustomValidity("Enter a name to continue.")
        return true
    })()""")
    session.pointer.move(720, 410)
    base = shot('base')
    session.pointer.move(180, 730)
    wait_for(lambda: hint().get('link') == session.base_url + '/Notes/archive', 3)
    assert 'text' not in hint() and not hint()['right']
    left = shot('left')
    wait_for(lambda: hint().get('text') == 'Open the notes archive', 3)
    tip = shot('tooltip')
    assert ImageChops.difference(left, tip).getbbox()
    session.pointer.move(180, 790)
    wait_for(lambda: hint().get('right'), 3)
    right = shot('right')
    for frame, x in [(left, 0), (right, 640)]:
        area = (x, 776, x + 640, 800)
        assert ImageChops.difference(base.crop(area), frame.crop(area)).getbbox()
    session.click_xy(180, 790)
    wait_for(lambda: js('window.clicked === true'), 3)
    session.pointer.move(720, 410)
    wait_for(lambda: not hint(), 3)
    session.click_xy(420, 220)
    wait_for(lambda: hint().get('text') == 'Enter a name to continue.', 3)
    shot('invalid')
    session.keys('Name')
    wait_for(lambda: not hint(), 3)
    subprocess.run(['swaymsg', '-s', str(next(session.runtime.glob('sway-ipc.*.sock'))),
                    'output HEADLESS-1 resolution 1600x1000'], env=session.env, check=True)
    wait_for(lambda: screen() == [1600, 1000, 1600, 1000], 5)
    wait_for(lambda: js('window.innerWidth') == 1600, 5)
    print('Link, tooltip, click-through, validation and output change passed')


if __name__ == '__main__':
    browser = golden['test_browser'](__doc__)
    out = ROOT / 'artifacts' / ('rune-hints-' + time.strftime('%Y%m%d-%H%M%S'))
    print(out)
    server = golden['GoldenFixtureServer']()
    try:
        with golden['GoldenSession'](out, browser, server.start(), 'rune') as session:
            check(session)
    finally:
        server.stop()
