#!/usr/bin/env python3
"""Exercise Wayland IME composition on an isolated seat with Rune's test client."""
import runpy
import select
import subprocess
import tempfile
import time
from pathlib import Path

from build_config import ROOT
from desktop_perf_harness import wait_for, stop_process

golden = runpy.run_path(str(ROOT / 'scripts/capture-rune-golden.py'))


def build(directory):
    fixture = ROOT.parent / 'DerpL/tests/rune'
    sources = [fixture / 'ime.c']
    for name in ('input-method-unstable-v2', 'virtual-keyboard-unstable-v1', 'wlr-virtual-pointer-unstable-v1'):
        xml = fixture / 'xml' / (name + '.xml')
        for action, suffix in [('client-header', '.h'), ('private-code', '.c')]:
            subprocess.run(['wayland-scanner', action, xml, directory / (name + suffix)], check=True)
        sources.append(directory / (name + '.c'))
    client = directory / 'ime'
    subprocess.run(['cc', '-I', directory, *sources, '-lwayland-client', '-lxkbcommon', '-o', client], check=True)
    return client


def compose(session, client, focus, name):
    assert session.env['XDG_RUNTIME_DIR'] == str(session.runtime)
    args = [client, '--expect-password'] if name == 'password' else [client]
    with subprocess.Popen(args, env=session.env, stdout=subprocess.PIPE, start_new_session=True, bufsize=0) as process:
        try:
            assert select.select([process.stdout], [], [], 4)[0] and process.stdout.readline() == b'ready\n'
            focus()
            assert select.select([process.stdout], [], [], 4)[0] and process.stdout.readline() == b'committed\n', name
            session.shot(name)
            if name == 'address':
                session.shortcut('a')
                session.shortcut('c')
                value = subprocess.check_output(['wl-paste', '--no-newline'], env=session.env, timeout=3)
                assert value == '猫'.encode()
                session.keys('-k', 'Escape')
            session.click_xy(650, 400)
            assert process.wait(timeout=3) == 0
        finally:
            stop_process(process)


def check(session, client):
    compose(session, client, lambda: session.shortcut('l'), 'address')
    context = session.snap()['tabs'][0]['context']
    js = lambda code: session.conn.evaluate(context, code)
    js("""(() => {
        const input = document.createElement('input')
        input.id = 'ime'
        input.style = 'position:fixed;left:100px;top:80px;width:300px;height:60px;font-size:24px'
        document.body.append(input)
        return true
    })()""")
    def focus_input():
        session.click_xy(188, 186)
        wait_for(lambda: js('document.activeElement.id') == 'ime', 2)
    compose(session, client, focus_input, 'page')
    wait_for(lambda: js('document.querySelector("#ime").value') == '猫', 4)
    js("""(() => {
        const input = document.querySelector('#ime')
        input.type = 'password'
        input.value = 'fixture'
        return true
    })()""")
    compose(session, client, focus_input, 'password')
    wait_for(lambda: js('document.querySelector("#ime").value') == 'fixture猫', 4)
    print('Wayland IME passed in the address bar, page and password field')


if __name__ == '__main__':
    browser = golden['test_browser'](__doc__)
    out = ROOT / 'artifacts' / ('rune-ime-' + time.strftime('%Y%m%d-%H%M%S'))
    print(out)
    with tempfile.TemporaryDirectory() as tmp:
        client = build(Path(tmp))
        server = golden['GoldenFixtureServer']()
        try:
            with golden['GoldenSession'](out, browser, server.start(), 'rune') as session:
                check(session, client)
        finally:
            server.stop()
