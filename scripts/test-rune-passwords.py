#!/usr/bin/env python3
"""Exercise the Rune password dialog on a private Wayland seat and secret service."""
import argparse
import runpy
import sqlite3
import subprocess
import time
from pathlib import Path
from contextlib import ExitStack

from PIL import Image, ImageChops

from build_config import ROOT, engine_build
from desktop_perf_harness import wait_for

golden = runpy.run_path(str(ROOT / 'scripts/capture-rune-golden.py'))


class PasswordSession(golden['GoldenSession']):
    def launch_browser(self, log, *urls):
        assert Path(self.env['HOME']).parent == Path(self.temp.name)
        assert self.env['XDG_RUNTIME_DIR'] == str(self.runtime)
        self.env['GIO_USE_VFS'] = 'local'
        self.env.pop('GNOME_KEYRING_CONTROL', None)
        self.env.pop('DBUS_STARTER_ADDRESS', None)
        bus = subprocess.Popen(['dbus-daemon', '--session', '--nofork', '--print-address=1'],
                               stdout=subprocess.PIPE, env=self.env, text=True, start_new_session=True)
        cleanup.callback(golden['stop_process'], bus)
        address = bus.stdout.readline().strip()
        assert address.startswith('unix:')
        self.env['DBUS_SESSION_BUS_ADDRESS'] = address
        daemon = subprocess.Popen(['gnome-keyring-daemon', '--foreground', '--unlock', '--components=secrets'],
                                  stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, env=self.env, start_new_session=True)
        cleanup.callback(golden['stop_process'], daemon)
        daemon.stdin.write(b'isolated-derpbird-fixture')
        daemon.stdin.close()
        wait_for(lambda: b'true' in subprocess.check_output([
            'gdbus', 'call', '--session', '--dest', 'org.freedesktop.DBus', '--object-path',
            '/org/freedesktop/DBus', '--method', 'org.freedesktop.DBus.NameHasOwner',
            'org.freedesktop.secrets'], env=self.env, timeout=2), 5)
        super().launch_browser(log, *urls)


def check(session):
    session.cmd(type='shell.set-chrome-layout', layout={'preset':'sidebar','side':'left','address':'top'}, scope='global')
    time.sleep(.5)
    session.click_xy(1258, 20)
    session.click_xy(1080, 538)
    def detail(name):
        shot = Image.open(session.shot(name, .45)).convert('RGB').crop((400, 140, 880, 660))
        shot.save(session.out / (name + '-detail.png'))
        return shot
    empty = detail('passwords')
    session.click_xy(746, 433)
    add = detail('add')
    assert ImageChops.difference(empty, add).getbbox()
    session.keys('https://example.test')
    session.click_xy(544, 405)
    session.keys('sample')
    session.click_xy(544, 477)
    session.keys('synthetic')
    detail('entry')
    session.click_xy(795, 533)
    detail('library')

    def count():
        db = session.profile / 'data/Credentials/Credentials.db'
        if not db.exists():
            return -1
        with sqlite3.connect(db.as_uri() + '?mode=ro', uri=True) as catalog:
            return catalog.execute('SELECT count(*) FROM Credentials WHERE origin=? AND username=?',
                                   ('https://example.test', 'sample')).fetchone()[0]
    assert count() == 1, 'Expected one saved login in the disposable catalog'
    session.keys('-k', 'Escape')
    session.cmd(type='shell.set-appearance', theme='light', alwaysClose=True)
    time.sleep(.4)
    session.click_xy(1258, 20)
    session.click_xy(1080, 538)
    detail('light-library')
    session.click_xy(512, 419)
    detail('edit')
    session.click_xy(480, 497)
    def paste(*args):
        return subprocess.run(['wl-paste', *args], env=session.env, timeout=3,
                              stdout=subprocess.PIPE, stderr=subprocess.DEVNULL).stdout
    wait_for(lambda: b'application/x-kde-passwordManagerHint' in paste('--list-types'), 3)
    assert paste('--no-newline') == b'synthetic'
    time.sleep(30.2)
    assert b'application/x-kde-passwordManagerHint' not in paste('--list-types')
    session.keys('-k', 'Escape')
    time.sleep(.4)
    session.click_xy(512, 419)
    session.click_xy(481, 545)
    assert count() == 1, 'Delete must require confirmation'
    session.click_xy(481, 545)
    detail('light-passwords')
    assert count() == 0, 'Expected deletion from disposable catalog'
    session.keys('-k', 'Escape')
    print('Rune password dialog checks passed')


def check_form(session, context):
    def evaluate(script):
        return session.conn.evaluate(context, script)

    assert evaluate("""(() => {
        document.body.innerHTML = `<button id="outside" style="position:fixed;left:200px;top:320px;width:300px;height:36px">Outside</button>
            <form style="position:fixed;left:200px;top:160px">
            <input id="login" name="username" autocomplete="username" style="width:300px;height:40px;box-sizing:border-box;display:block">
            <input id="secret" type="password" autocomplete="current-password" style="width:300px;height:40px;box-sizing:border-box;display:block">
            <button type="submit">Sign in</button></form>`;
        document.body.style.background = 'white';
        document.querySelector('#outside').onclick = () => window.clickedOutside = true;
        return true;
    })()""")
    time.sleep(.35)
    x, y = 520, 220
    empty = "!document.querySelector('#login').value && !document.querySelector('#secret').value"
    session.click_xy(x, y)
    session.shot('field', .6)
    assert 'credentialAutofill' not in session.snap()
    assert evaluate(empty)
    session.keys('-k', 'Escape')
    session.shot('dismissed', .35)
    assert evaluate(empty + " && document.activeElement.id === 'login'")
    session.click_xy(x, y)
    time.sleep(.45)
    session.click_xy(x, y + 160)
    wait_for(lambda: evaluate("window.clickedOutside === true"), 2)
    assert evaluate(empty)
    session.click_xy(x, y + 40)
    session.shot('password-field', .45)
    session.click_xy(x, y + 136)
    wait_for(lambda: evaluate("document.querySelector('#login').value === 'sample' && document.querySelector('#secret').value === 'fixture'"), 3)
    print('Explicit HTML form fill passed')
    assert evaluate('''(() => {
        document.querySelector("form").reset();
        document.querySelector("form").style.top = "640px";
        return true;
    })()''')
    time.sleep(.25)
    session.click_xy(x, 700)
    session.shot('flipped', .45)
    assert evaluate(empty)
    session.click_xy(x, 653)
    wait_for(lambda: evaluate("document.querySelector('#login').value === 'sample' && document.querySelector('#secret').value === 'fixture'"), 3)
    print('Bottom edge popup passed')
    evaluate("(document.querySelector('form').style.top = '160px', true)")
    time.sleep(.25)
    session.click_xy(x, y)
    session.shot('before-navigation', .5)
    evaluate("(setTimeout(() => location.href = '/', 50), true)")
    wait_for(lambda: evaluate("location.pathname === '/' && document.readyState === 'complete'"), 5)
    assert evaluate('''(() => {
        document.body.innerHTML = `<button style="position:fixed;inset:0;width:100%;height:100%">New document</button>`;
        document.querySelector("button").onclick = () => window.newClick = true;
        return true;
    })()''')
    time.sleep(.4)
    session.click_xy(x, y + 96)
    wait_for(lambda: evaluate("window.newClick === true"), 2)
    print('Dismissal, outside click and navigation passed')


def check_saved_sign_in(session):
    session.cmd(type='shell.set-chrome-layout', layout={'preset':'sidebar','side':'left','address':'top'}, scope='global')
    time.sleep(.5)
    session.click_xy(1258, 20)
    session.click_xy(1080, 538)
    time.sleep(.4)
    session.click_xy(746, 433)
    session.keys(session.base_url)
    session.click_xy(544, 405)
    session.keys('sample')
    session.click_xy(544, 477)
    session.keys('fixture')
    session.click_xy(795, 533)
    time.sleep(.5)
    session.keys('-k', 'Escape')
    time.sleep(.35)
    context = next(t['context'] for t in session.snap()['tabs'] if t['active'])
    session.conn.evaluate(context, """(setTimeout(() => location.href = '/sign-in', 50), true)""")
    wait_for(lambda: (session.snap().get('dialog') or {}).get('kind') == 'http-auth', 6)
    session.shot('saved-sign-in', .6)
    challenge = session.snap()['dialog']
    assert challenge['title'] == session.base_url
    assert 'accounts' not in challenge
    session.click_xy(600, 344)
    wait_for(lambda: not session.snap().get('dialog'), 3)
    wait_for(lambda: session.conn.evaluate(context, "document.title === 'sign-in'"), 5)
    print('Saved HTTP sign-in passed')
    check_form(session, context)

    # A different port is a different origin, even for the same host and realm.
    other = golden['GoldenFixtureServer']()
    cleanup.callback(other.stop)
    origin = other.start()
    assert origin != session.base_url
    session.conn.evaluate(context, f"(setTimeout(() => location.href = '{origin}/sign-in', 50), true)")
    wait_for(lambda: (session.snap().get('dialog') or {}).get('title') == origin, 6)
    session.shot('different-port', .6)
    session.click_xy(600, 344)
    time.sleep(.5)
    assert session.snap()['dialog']['title'] == origin
    session.click_xy(600, 405)
    session.keys('sample')
    session.keys('-k', 'Tab')
    session.keys('fixture')
    session.keys('-k', 'Return')
    wait_for(lambda: not session.snap().get('dialog'), 3)
    wait_for(lambda: session.conn.evaluate(context, f"location.origin === '{origin}' && document.title === 'sign-in'"), 5)
    print('Cross-port isolation and manual sign-in passed')
    session.shot("save-offer", .7)
    assert "credentialProposal" not in session.snap()

    def saved():
        db = session.profile / 'data/Credentials/Credentials.db'
        with sqlite3.connect(db.as_uri() + '?mode=ro', uri=True) as catalog:
            return catalog.execute('SELECT count(*) FROM Credentials WHERE origin=? AND username=?',
                                   (origin, 'sample')).fetchone()[0]

    assert saved() == 0
    session.click_xy(1122, 20)
    session.shot('confirm-save')
    assert saved() == 0
    session.click_xy(790, 502)
    wait_for(lambda: saved() == 1, 3)
    print('Explicit save after HTTP sign-in passed')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--sign-in-only', action='store_true')
    parser.add_argument('--browser', type=Path, default=engine_build() / 'bin/ladybird')
    args = parser.parse_args()
    with ExitStack() as cleanup:
        server = golden['GoldenFixtureServer']()
        cleanup.callback(server.stop)
        out = ROOT / 'artifacts' / ('rune-passwords-' + time.strftime('%Y%m%d-%H%M%S'))
        print(out)
        with PasswordSession(out, args.browser.resolve(), server.start(), 'rune') as session:
            if not args.sign_in_only:
                check(session)
            check_saved_sign_in(session)
