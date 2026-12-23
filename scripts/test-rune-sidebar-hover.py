"""Check the resize grip on a real, isolated Wayland output."""
from pathlib import Path
import runpy
import subprocess
import time

from PIL import Image

from build_config import ROOT

golden = runpy.run_path(str(ROOT / 'scripts/capture-rune-golden.py'))


class Session(golden['GoldenSession']):
    def launch_browser(self, log, *urls):
        self.env['DERPBIRD_PROFILE'] = str(self.profile)
        super().launch_browser(log, *urls)


def check(session, side, preset):
    session.cmd(type='shell.set-chrome-layout', scope='window',
                layout=dict(preset=preset, side=side, address='top', autoHide=False))
    session.cmd(type='shell.set-sidebar-width', scope='window', width=300)
    left = side == 'left'
    edge = 298 if left else session.width - 298
    page = session.width // 2

    def sample(name, delay, x=edge):
        with Image.open(session.shot(f'{preset}-{side}-{name}', delay)) as shot:
            return shot.getpixel((x, 400))

    session.pointer.move(page, 400)
    idle = sample('idle', .45)
    session.pointer.move(edge, 400)
    quick = sample('quick', .08)
    session.pointer.move(page, 400)
    crossed = sample('crossed', .4)
    session.pointer.move(edge, 400)
    held = sample('held', .4)
    session.pointer.move(page, 400)
    gone = sample('gone', .1)
    print(side, preset, idle, quick, crossed, held, gone, flush=True)
    assert idle == quick == crossed == gone and held != idle
    session.pointer.move(edge, 400)
    session.pointer.button(True)
    try:
        session.pointer.move(edge + (40 if left else -40), 400)
        assert sample('drag', .1, edge + (38 if left else -38)) == held
    finally:
        session.pointer.button(False)
    session.pointer.move(page, 400)
    assert sample('released', .15, edge + (38 if left else -38)) == idle


if __name__ == '__main__':
    browser = golden['test_browser'](__doc__)
    out = ROOT / 'artifacts' / ('rune-sidebar-hover-' + time.strftime('%Y%m%d-%H%M%S'))
    print(out)
    server = golden['GoldenFixtureServer']()
    try:
        with Session(out, browser, server.start(), 'rune') as session:
            sock = next(session.runtime.glob("sway-ipc.*.sock"))
            subprocess.run(["swaymsg", "-s", str(sock), "seat seat0 hide_cursor 0"], env=session.env, check=True)
            for preset in ('sidebar', 'compact'):
                for side in ('left', 'right'):
                    check(session, side, preset)
    finally:
        server.stop()
