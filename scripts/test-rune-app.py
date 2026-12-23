#!/usr/bin/env python3
"""Standalone web app in an isolated Sway seat and disposable profile."""
import argparse
import hashlib
import json
import subprocess
from pathlib import Path
import runpy
import time

from build_config import ROOT, engine_build
from desktop_perf_harness import wait_for

fixtures = runpy.run_path(str(ROOT / 'scripts/test-rune-thumbnails.py'))


class AppSession(fixtures['ThumbnailSession']):
    def launch_browser(self, log, *urls):
        super().launch_browser(log, '--app', self.base_url + '/app/start')


def check(session):
    window = session.snap()
    context = window['tabs'][0]['context']

    def urls():
        return [[tab['url'].removeprefix(session.base_url) for tab in win['tabs']] for win in session.windows()]

    def js(script):
        return session.conn.evaluate(context, script)

    wait_for(lambda: js('document.readyState === "complete"'), 5)
    session.shot('standalone')
    print('Viewport', js('innerWidth'), js('innerHeight'))
    assert js('innerWidth === 1280 && innerHeight === 800')


    assert window['appWindow'] and not window['fullscreen']
    app_id = 'org.derpbird.App.' + hashlib.sha256((session.base_url + '/app/start').encode()).hexdigest()[:32]
    socket = next(session.runtime.glob('sway-ipc.*.sock'))
    tree = json.loads(subprocess.check_output(['swaymsg', '-s', socket, '-r', '-t', 'get_tree'], env=session.env))
    assert app_id in json.dumps(tree)
    assert urls() == [['/app/start']]

    def click_link(path, attrs='', x=700):
        js(f"""(() => {{
            const a = document.createElement('a');
            a.href = '{path}';
            {attrs}
            a.textContent = 'Open link';
            a.style = 'position:fixed;inset:0;display:block';
            document.body.replaceChildren(a);
            return true;
        }})()""")
        time.sleep(0.2)
        session.click_xy(x, 400)

    click_link('/app/next')
    wait_for(lambda: urls() == [['/app/next']] and js('document.readyState === "complete"'), 6)
    click_link('/swatch.png', "a.download = 'sample.png';")
    wait_for(lambda: any(d['status'] == 'Finished' for d in session.snap()['rows']), 6)
    session.shot('toast')
    js("(() => { document.body.innerHTML = '<button>Outside toast</button>'; document.onclick=()=>window.clicked=true; return true })()")
    session.click_xy(200, 200)
    wait_for(lambda: js('window.clicked === true'), 3)
    session.click_xy(1239, 749)
    wait_for(lambda: session.snap()['rows'] == [], 3)
    assert session.snap()['downloads'][0]['status'] == 'Finished'
    session.shot('dismissed')

    click_link('/outside')
    wait_for(lambda: urls() == [['/app/next'], ['/outside']], 6)
    session.shot('outside')
    click_link('/app/new', "a.target = '_blank';", x=300)
    wait_for(lambda: len(urls()) == 2 and urls()[0] == ['/app/next'] and
             sorted(urls()[1]) == ['/app/new', '/outside'], 6)
    session.shot('new-tab')
    session.shortcut('q')
    assert session.browser.wait(timeout=10) == 0
    session.conn.close()
    session.conn = None
    fixtures['golden']['GoldenSession'].launch_browser(session, 'restore.log')
    wait_for(lambda: len(urls()) == 1 and sorted(urls()[0]) == ['/app/new', '/outside'], 6)
    assert not session.snap().get('appWindow')
    # When a regular profile is already running, a second --app invocation
    # passes the request to its Hub. Never replace or group its existing tabs.
    forwarded = session._launch([session.binary, '--profile-path', session.profile,
                                 '--app', session.base_url + '/app/start'], 'forward.log', session.env)
    try:
        assert forwarded.wait(timeout=10) == 0
    finally:
        if forwarded.poll() is None:
            forwarded.terminate()
            forwarded.wait(timeout=5)
    wait_for(lambda: len(urls()) == 2 and urls()[1] == ['/app/start'], 6)
    assert sorted(urls()[0]) == ['/app/new', '/outside']
    session.shot('forwarded')
    print('Standalone scope, download toast, new tabs, session restore and --app forwarding passed')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--browser', type=Path, default=engine_build() / 'bin/ladybird')
    args = parser.parse_args()
    server = fixtures['ThumbnailFixtureServer']()
    out = ROOT / 'artifacts' / ('rune-app-' + time.strftime('%Y%m%d-%H%M%S'))
    print(out)
    try:
        with AppSession(out, args.browser.resolve(), server.start(), 'rune', restore=True) as session:
            check(session)
    finally:
        server.stop()
