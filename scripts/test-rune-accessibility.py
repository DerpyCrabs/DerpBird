#!/usr/bin/env python3
"""Exercise Rune AT-SPI accessibility on an isolated Wayland seat and private D-Bus/AT-SPI bus."""
import argparse
import json
import os
import re
import runpy
import shutil
import subprocess
import sys
import time
from pathlib import Path

from build_config import ROOT, engine_build
from desktop_perf_harness import wait_for

INITIAL_BUTTON_NAME = 'Sample action'
UPDATED_BUTTON_NAME = 'Sample action 1'

ISOLATED_ENV_STRIP = (
    'AT_SPI_BUS_ADDRESS',
    'DBUS_STARTER_ADDRESS',
    'DBUS_STARTER_BUS_TYPE',
    'NO_AT_BRIDGE',
    'GTK_A11Y',
    'DESKTOP_SESSION',
    'XDG_CURRENT_DESKTOP',
    'XDG_SESSION_DESKTOP',
    'GNOME_DESKTOP_SESSION_ID',
    'KDE_FULL_SESSION',
    'SESSION_MANAGER',
)

FIXTURE_JS = """(() => {
    window.__a11yCount = 0;
    document.title = 'Accessibility Fixture';
    document.body.innerHTML = `
        <main>
            <h1>Accessibility Fixture</h1>
            <button id="sample-action" type="button">Sample action</button>
            <input aria-label="Sample text" value="Слово 🐈">
            <input type="password" aria-label="Private field" value="synthetic">
            <p id="sample-count">Count: 0</p>
        </main>
    `;
    const button = document.getElementById('sample-action');
    const count = document.getElementById('sample-count');
    button.addEventListener('click', () => {
        window.__a11yCount += 1;
        count.textContent = 'Count: ' + window.__a11yCount;
        button.textContent = 'Sample action ' + window.__a11yCount;
    });
    return true;
})()"""


def find_helper_binary(name: str) -> str:
    candidates = (
        Path('/usr/libexec') / name,
        Path('/usr/lib') / name,
        Path('/usr/lib/at-spi2-core') / name,
    )
    for candidate in candidates:
        if candidate.is_file() and os.access(candidate, os.X_OK):
            return str(candidate)
    resolved = shutil.which(name)
    if resolved:
        return resolved
    raise FileNotFoundError(f'Required AT-SPI helper not found: {name}')


def dbus_name_has_owner(env: dict[str, str], bus_name: str, *, address: str | None = None) -> bool:
    cmd = ['gdbus', 'call']
    cmd += ['--address', address] if address else ['--session']
    cmd += [
        '--dest', 'org.freedesktop.DBus',
        '--object-path', '/org/freedesktop/DBus',
        '--method', 'org.freedesktop.DBus.NameHasOwner',
        bus_name,
    ]
    proc = subprocess.run(cmd, env=env, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=3)
    return proc.returncode == 0 and b'true' in proc.stdout


def query_a11y_bus_address(env: dict[str, str]) -> str | None:
    proc = subprocess.run(
        [
            'gdbus', 'call', '--session',
            '--dest', 'org.a11y.Bus',
            '--object-path', '/org/a11y/bus',
            '--method', 'org.a11y.Bus.GetAddress',
        ],
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        text=True,
        timeout=3,
    )
    if proc.returncode != 0:
        return None
    match = re.search(r"'(unix:[^']+)'", proc.stdout)
    return match.group(1) if match else None


def run_atspi_probe(expected_app: str, initial_name: str, updated_name: str, timeout: float) -> int:
    dbus_addr = os.environ.get('DBUS_SESSION_BUS_ADDRESS', '')
    a11y_addr = os.environ.get('AT_SPI_BUS_ADDRESS', '')
    assert dbus_addr.startswith('unix:'), f'Expected isolated session bus, got {dbus_addr!r}'
    assert a11y_addr.startswith('unix:'), f'Expected isolated AT-SPI bus, got {a11y_addr!r}'

    import gi
    gi.require_version('Atspi', '2.0')
    from gi.repository import Atspi

    Atspi.init()

    def safe_role(obj):
        try:
            return obj.get_role()
        except Exception:
            return None

    def safe_name(obj):
        try:
            return obj.get_name()
        except Exception:
            return None

    def find_descendant(root, roles, *, name: str | None = None, max_depth: int = 30):
        role_set = roles if isinstance(roles, tuple) else (roles,)

        def walk(node, depth):
            if node is None or depth > max_depth:
                return None
            if safe_role(node) in role_set and (name is None or safe_name(node) == name):
                return node
            try:
                count = node.get_child_count()
            except Exception:
                return None
            for i in range(count):
                try:
                    child = node.get_child_at_index(i)
                except Exception:
                    continue
                hit = walk(child, depth + 1)
                if hit is not None:
                    return hit
            return None

        return walk(root, 0)

    def find_app():
        desktop = Atspi.get_desktop(0)
        if desktop is None:
            return None
        try:
            count = desktop.get_child_count()
        except Exception:
            return None
        for i in range(count):
            try:
                child = desktop.get_child_at_index(i)
            except Exception:
                continue
            if child is not None and safe_role(child) == Atspi.Role.APPLICATION and safe_name(child) == expected_app:
                return child
        return None

    def locate_chain():
        app = find_app()
        if app is None:
            return None
        try:
            app.set_cache_mask(Atspi.Cache.NONE)
        except Exception:
            pass
        frame = find_descendant(app, Atspi.Role.FRAME)
        if frame is None:
            return None
        doc = find_descendant(frame, (Atspi.Role.DOCUMENT_WEB, Atspi.Role.DOCUMENT_FRAME))
        if doc is None:
            return None
        button = find_descendant(doc, Atspi.Role.PUSH_BUTTON, name=initial_name)
        if button is None:
            return None
        return app, frame, doc, button

    try:
        app, frame, doc, button = wait_for(locate_chain, timeout)
    except TimeoutError:
        def dump(node, depth=0):
            if node and depth < 8:
                print(depth, node.get_role_name(), safe_name(node), node.get_child_count(), file=sys.stderr)
                for i in range(min(25, node.get_child_count())):
                    dump(node.get_child_at_index(i), depth + 1)
        dump(Atspi.get_desktop(0))
        raise

    n_actions = Atspi.Action.get_n_actions(button)
    actions = [Atspi.Action.get_action_name(button, i) for i in range(n_actions)]
    action_index = next(
        (i for i, action in enumerate(actions) if (action or '').lower() in ('press', 'click', 'activate')),
        0 if n_actions > 0 else None,
    )
    assert action_index is not None, f'Button {initial_name!r} exposes no AT-SPI actions'
    assert Atspi.Action.do_action(button, action_index), f'Atspi.Action.do_action({action_index}) failed'

    def name_propagated():
        try:
            button.clear_cache()
            if button.get_name() == updated_name:
                return button.get_name()
        except Exception:
            pass
        try:
            doc.clear_cache()
        except Exception:
            pass
        refreshed = find_descendant(doc, Atspi.Role.PUSH_BUTTON, name=updated_name)
        return safe_name(refreshed) if refreshed is not None else None

    propagated_name = wait_for(name_propagated, timeout)
    text = find_descendant(doc, (Atspi.Role.ENTRY, Atspi.Role.TEXT), name='Sample text')
    assert text and Atspi.Text.get_text(text, 0, -1) == 'Слово 🐈'
    assert Atspi.Text.get_character_count(text) == 7
    secret = find_descendant(doc, Atspi.Role.PASSWORD_TEXT)
    assert secret and 'synthetic' not in Atspi.Text.get_text(secret, 0, -1)
    address = find_descendant(frame, (Atspi.Role.ENTRY, Atspi.Role.TEXT), name='Address or search')
    assert address and '/Notes' in Atspi.Text.get_text(address, 0, -1)
    create = find_descendant(frame, Atspi.Role.PUSH_BUTTON, name='New tab')
    assert create and Atspi.Action.do_action(create, 0)
    print(json.dumps({
        'app': safe_name(app),
        'frameRole': frame.get_role_name(),
        'documentRole': doc.get_role_name(),
        'initialButtonName': initial_name,
        'action': actions[action_index],
        'updatedButtonName': propagated_name,
    }))
    return 0


def make_session_class(golden):
    class AccessibilitySession(golden['GoldenSession']):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, **kwargs)
            self._a11y_procs = []

        def __enter__(self):
            try:
                return super().__enter__()
            except BaseException:
                self.__exit__(*sys.exc_info())
                raise

        def launch_browser(self, log, *urls):
            assert Path(self.env['HOME']).parent == Path(self.temp.name)
            assert self.env['XDG_RUNTIME_DIR'] == str(self.runtime)
            for key in ISOLATED_ENV_STRIP:
                self.env.pop(key, None)

            session_bus_path = self.runtime / 'dbus-session'
            bus = subprocess.Popen(
                [
                    'dbus-daemon', '--session', '--nofork', '--nopidfile',
                    f'--address=unix:path={session_bus_path}', '--print-address=1',
                ],
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                env=self.env,
                text=True,
                start_new_session=True,
            )
            self._a11y_procs.append(bus)
            address = bus.stdout.readline().strip()
            assert address.startswith('unix:') and str(session_bus_path) in address, address
            self.env['DBUS_SESSION_BUS_ADDRESS'] = address

            launcher_bin = find_helper_binary('at-spi-bus-launcher')
            launcher = self._launch([launcher_bin, '--launch-immediately'],
                                    'at-spi-bus-launcher.log', self.env)
            self._a11y_procs.append(launcher)
            wait_for(lambda: dbus_name_has_owner(self.env, 'org.a11y.Bus'), 10)
            a11y_address = wait_for(lambda: query_a11y_bus_address(self.env), 10)
            assert a11y_address.startswith('unix:'), a11y_address
            self.env['AT_SPI_BUS_ADDRESS'] = a11y_address

            if not dbus_name_has_owner(self.env, 'org.a11y.atspi.Registry', address=a11y_address):
                registryd_bin = find_helper_binary('at-spi2-registryd')
                registryd = self._launch([registryd_bin], 'at-spi2-registryd.log', self.env)
                self._a11y_procs.append(registryd)
            wait_for(lambda: dbus_name_has_owner(self.env, 'org.a11y.atspi.Registry', address=a11y_address), 10)

            super().launch_browser(log, *urls)

        def __exit__(self, *exc):
            try:
                if self.conn:
                    self.conn.close()
                    self.conn = None
                if self.pointer:
                    self.pointer.close()
                    self.pointer = None
                golden['stop_process'](self.browser)
                self.browser = None
                for proc in reversed(self._a11y_procs):
                    golden['stop_process'](proc)
                self._a11y_procs.clear()
            finally:
                super().__exit__(*exc)

    return AccessibilitySession


def check(session):
    context = next(t['context'] for t in session.snap()['tabs'] if t['active'])
    js = lambda code: session.conn.evaluate(context, code)
    assert js(FIXTURE_JS) is True
    assert js('window.__a11yCount') == 0

    # Activate after initial page load, as when a screen reader starts mid-session.
    subprocess.run(['gdbus', 'call', '--session', '--dest', 'org.a11y.Bus',
                    '--object-path', '/org/a11y/bus', '--method', 'org.freedesktop.DBus.Properties.Set',
                    'org.a11y.Status', 'IsEnabled', '<true>'], env=session.env, check=True,
                   stdout=subprocess.DEVNULL, timeout=5)
    probe_env = dict(session.env)
    probe = subprocess.run(
        [
            sys.executable, str(Path(__file__).resolve()),
            '--atspi-probe',
            '--app', 'DerpBird',
            '--initial-name', INITIAL_BUTTON_NAME,
            '--updated-name', UPDATED_BUTTON_NAME,
            '--timeout', '10',
        ],
        env=probe_env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        timeout=30,
    )
    assert probe.returncode == 0, f'AT-SPI probe failed ({probe.returncode}):\n{probe.stderr}\n{probe.stdout}'
    result = json.loads(probe.stdout.strip().splitlines()[-1])
    assert result['app'] == 'DerpBird', result
    assert result['updatedButtonName'] == UPDATED_BUTTON_NAME, result

    wait_for(lambda: js('window.__a11yCount') == 1, 5)
    assert js('document.getElementById("sample-count").textContent') == 'Count: 1'
    assert js('document.getElementById("sample-action").textContent') == UPDATED_BUTTON_NAME
    wait_for(lambda: len(session.snap()['tabs']) == 2, 5)
    print('Rune AT-SPI accessibility checks passed:', json.dumps(result))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--browser', type=Path, default=engine_build() / 'bin/ladybird')
    parser.add_argument('--atspi-probe', action='store_true', help=argparse.SUPPRESS)
    parser.add_argument('--app', default='DerpBird', help=argparse.SUPPRESS)
    parser.add_argument('--initial-name', default=INITIAL_BUTTON_NAME, help=argparse.SUPPRESS)
    parser.add_argument('--updated-name', default=UPDATED_BUTTON_NAME, help=argparse.SUPPRESS)
    parser.add_argument('--timeout', type=float, default=15.0, help=argparse.SUPPRESS)
    args = parser.parse_args()

    if args.atspi_probe:
        raise SystemExit(run_atspi_probe(args.app, args.initial_name, args.updated_name, args.timeout))

    golden = runpy.run_path(str(ROOT / 'scripts/capture-rune-golden.py'))
    session_cls = make_session_class(golden)
    server = golden['GoldenFixtureServer']()
    out = ROOT / 'artifacts' / ('rune-accessibility-' + time.strftime('%Y%m%d-%H%M%S'))
    print(out)
    try:
        with session_cls(out, args.browser.resolve(), server.start(), 'rune') as session:
            check(session)
    finally:
        server.stop()


if __name__ == '__main__':
    main()
