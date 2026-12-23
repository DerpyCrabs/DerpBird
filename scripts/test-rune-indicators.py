#!/usr/bin/env python3
"""Exercise trusted tab indicators using Ladybird's synthetic media backends only."""
import argparse
import os
from pathlib import Path
import runpy
import shutil
import tempfile
import time

from PIL import Image

from build_config import ROOT
from desktop_perf_harness import wait_for

golden = runpy.run_path(str(ROOT / 'scripts/capture-rune-golden.py'))


def synthetic_runtime(package, dest):
    # Keep executable paths in the disposable prefix so even Hub's helper lookup
    # cannot fall through to a platform camera or audio server.
    source = package.resolve() / 'usr/lib/derpbird'
    helpers = dest / 'libexec'
    for folder in ('bin', 'lib', 'libexec', 'share'):
        shutil.copytree(source / folder, dest / folder, copy_function=os.link, symlinks=True)
    for service in ('camera', 'audio'):
        helper = helpers / ('ladybird-' + service)
        assert helper.is_file() and not helper.is_symlink()
        helper.rename(helper.with_suffix('.real'))
        helper.write_text('#!/bin/sh\nset -e\ntouch "$0.started"\nexec "$0.real" --headless "$@"\n')
        helper.chmod(0o700)
    return dest / 'bin/ladybird'


class MediaSession(golden['GoldenSession']):
    def launch_browser(self, log, *urls):
        self.env.update(PIPEWIRE_REMOTE='derpbird-invalid', PULSE_SERVER='unix:' + str(self.runtime / 'no-pulse'),
                        PIPEWIRE_RUNTIME_DIR=str(self.runtime), PULSE_RUNTIME_PATH=str(self.runtime / 'pulse'))
        super().launch_browser(log, *urls)


def check(session):
    tab = session.snap()['tabs'][0]
    def js(script):
        return session.conn.evaluate(tab['context'], script)

    def state():
        return next(t for t in session.snap()['tabs'] if t['id'] == tab['id'])

    def start(kind):
        js(f"""(() => {{
            document.body.innerHTML = '<button style="position:fixed;inset:0">Test {kind}</button>';
            document.querySelector('button').onclick = async () => {{
                try {{
                    window[{kind!r}] = await navigator.mediaDevices.getUserMedia({{{kind}:true}});
                }} catch (e) {{ window.failure = String(e); }}
            }};
            return true;
        }})()""")
        time.sleep(0.2)
        session.click_xy(700, 400)
        def pending():
            assert not js("window.failure || ''"), js("window.failure")
            return session.snap().get('dialog')
        prompt = wait_for(pending, 6)
        assert prompt['kind'] == 'permission', prompt
        session.shot(kind + '-prompt')
        device = 'camera' if kind == 'video' else 'microphone'
        assert prompt['title'] == f'Allow {device} access?', prompt['title']
        assert prompt['message'].startswith(session.base_url)
        session.click_xy(640, 354)  # Allow this time
        wait_for(lambda: not pending(), 4)
        label = wait_for(lambda: js(f"window.{kind}?.getTracks?.()[0]?.label || ''"), 6)
        print(kind, label)
        assert label in ('Synthetic camera', 'Null input')
        session.shot(kind + '-active')
        key = 'usingCamera' if kind == 'video' else 'usingMicrophone'
        wait_for(lambda: state().get(key), 3)
        assert session.snap()['windowInfo'][key]

    start('video')
    start('audio')

    def check_badge(name, box, expected=True):
        image = Image.open(session.shot(name)).convert('RGB').crop(box)
        rgb = iter(image.tobytes())
        red = sum(r > 179 and r > g + 40 and r > b + 40 for r, g, b in zip(rgb, rgb, rgb))
        assert (red >= 12) == expected, (name, red)

    session.keys('-k', 'F11')
    wait_for(lambda: session.snap()['fullscreen'], 4)
    check_badge('fullscreen', (8, 8, 100, 54))
    session.keys('-k', 'Escape')
    wait_for(lambda: not session.snap()['fullscreen'], 4)
    session.cmd(type='tab.create', url=session.base_url + '/Docs', private=False)
    wait_for(lambda: session.snap()['activeTabId'] != tab['id'], 4)
    assert session.snap()['windowInfo']['usingMicrophone']
    check_badge('background', (15, 5, 48, 34))
    session.cmd(type='tab.pin', tabId=tab['id'], value=True)
    time.sleep(0.35)
    check_badge('pinned', (0, 0, 58, 38))
    session.cmd(type='shell.set-chrome-layout', layout={'preset':'sidebar', 'side':'left', 'address':'top'}, scope='window')
    time.sleep(0.3)
    check_badge('sidebar', (0, 42, 225, 148))
    js('window.video.getTracks()[0].stop()')
    time.sleep(0.3)
    assert state()['usingCamera']  # Hub lingers for three seconds
    wait_for(lambda: not state()['usingCamera'], 6)
    assert state()['usingMicrophone']
    check_badge('microphone-only', (0, 42, 225, 148))
    js('window.audio.getTracks()[0].stop()')
    wait_for(lambda: not state()['usingMicrophone'], 6)
    assert not session.snap()['windowInfo']['usingCamera']
    assert not session.snap()['windowInfo']['usingMicrophone']
    check_badge('stopped', (0, 42, 225, 148), False)
    session.cmd(type='tab.activate', tabId=tab['id'])
    session.cmd(type='tab.pin', tabId=tab['id'], value=False)
    js("""(() => {
        document.querySelector("button").onclick = () => {
            window.ctx = new AudioContext();
            window.osc = ctx.createOscillator();
            osc.connect(ctx.destination);
            osc.start();
            ctx.resume();
        };
        return true;
    })()""")
    time.sleep(0.3)
    session.click_xy(700, 400)
    wait_for(lambda: state()['audible'], 6)
    playing = Image.open(session.shot('playing')).convert('RGB')
    js("osc.stop()")
    wait_for(lambda: not state()['audible'], 7)
    silent = Image.open(session.shot('silent')).convert('RGB')
    # The sidebar's audio glyph disappears without changing the page.
    icon = (144, 52, 164, 72)
    assert playing.crop(icon).tobytes() != silent.crop(icon).tobytes()
    print('Camera, microphone, capture visibility, audio playback and indicator expiry passed')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('package', type=Path)
    args = parser.parse_args()
    out = ROOT / 'artifacts' / ('rune-indicators-' + time.strftime('%Y%m%d-%H%M%S'))
    print(out)
    server = golden['GoldenFixtureServer']()
    with tempfile.TemporaryDirectory(dir=ROOT / 'artifacts') as directory:
        runtime = Path(directory)
        binary = synthetic_runtime(args.package, runtime)
        try:
            with MediaSession(out, binary, server.start(), 'rune') as session:
                check(session)
                for name in ('camera', 'audio'):
                    assert (runtime / 'libexec' / f'ladybird-{name}.started').exists()
        finally:
            server.stop()
