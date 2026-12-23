#!/usr/bin/env python3
"""Check page shortcuts and cancelled defaults on a disposable Wayland seat."""
import argparse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import runpy
import threading
import time

from build_config import ROOT, engine_build
from desktop_perf_harness import wait_for

golden = runpy.run_path(str(ROOT / 'scripts/capture-rune-golden.py'))


def check(session):
    context = session.snap()['tabs'][0]['context']

    def evaluate(js):
        return session.conn.evaluate(context, js)

    session.click_xy(600, 400)
    assert evaluate("""(() => {
        history.replaceState(null, '', '#first');
        history.pushState(null, '', '#second');
        window.arrows = 0;
        document.addEventListener('keydown', e => {
            if (e.altKey && e.key === 'ArrowLeft' && ++window.arrows === 1)
                e.preventDefault();
        });
        return true;
    })()""")
    session.shortcut('Left', 'alt')
    wait_for(lambda: evaluate('window.arrows') == 1, 3)
    assert evaluate('location.hash') == '#second'
    session.shortcut('Left', 'alt')
    wait_for(lambda: evaluate('location.hash') == '#first', 3)
    session.shortcut('Right', 'alt')
    wait_for(lambda: evaluate('location.hash') == '#second', 3)
    print('Cancelled and unhandled history shortcuts passed')

    assert evaluate("""(() => {
        document.body.innerHTML = '<b id="source">fixture &lt;text&gt;</b><div id="target" contenteditable="true"></div>';
        const range = document.createRange();
        range.selectNode(document.getElementById('source'));
        getSelection().removeAllRanges();
        getSelection().addRange(range);
        return getSelection().toString();
    })()""") == 'fixture <text>'
    session.shortcut('c')
    evaluate("document.getElementById('target').focus()")
    session.shortcut('v')
    wait_for(lambda: evaluate("document.querySelector('#target b')?.textContent") == 'fixture <text>', 3)
    evaluate("document.getElementById('source').remove(), document.getElementById('target').replaceChildren()")
    session.keys('-M', 'ctrl', '-M', 'shift', '-k', 'v', '-m', 'shift', '-m', 'ctrl')
    wait_for(lambda: evaluate('document.body.textContent') == 'fixture <text>', 3)
    assert evaluate("document.getElementById('target').childElementCount") == 0
    print('Paste and match style passed')

    requested = threading.Event()
    release = threading.Event()

    class HeldRequest(BaseHTTPRequestHandler):
        def do_GET(self):
            requested.set()
            release.wait(10)
            self.close_connection = True

    with ThreadingHTTPServer(('127.0.0.1', 0), HeldRequest) as server:
        thread = threading.Thread(target=server.serve_forever)
        thread.start()
        try:
            evaluate(f"(setTimeout(() => location.href = 'http://127.0.0.1:{server.server_port}/slow', 50), true)")
            assert requested.wait(5)
            wait_for(lambda: session.snap()['tabs'][0]['loading'], 3)
            session.keys('-k', 'Escape')
            wait_for(lambda: not session.snap()['tabs'][0]['loading'], 3)
            assert evaluate('document.body.textContent') == 'fixture <text>'
            print('Escape stopped outstanding navigation and retained the document')
        finally:
            release.set()
            server.shutdown()
            thread.join()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--browser', type=Path, default=engine_build() / 'bin/ladybird')
    args = parser.parse_args()
    out = ROOT / 'artifacts' / ('rune-page-keys-' + time.strftime('%Y%m%d-%H%M%S'))
    print(out)
    server = golden['GoldenFixtureServer']()
    try:
        with golden['GoldenSession'](out, args.browser.resolve(), server.start(), 'rune') as session:
            check(session)
    finally:
        server.stop()
