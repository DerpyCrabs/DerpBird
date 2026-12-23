#!/usr/bin/env python3
"""Exercise the unpacked browser's proxy editor UI with a private file portal."""
from contextlib import ExitStack
import json
import runpy
import subprocess
import time


from gi.repository import Gio, GLib

from build_config import ROOT
from desktop_perf_harness import wait_for

golden = runpy.run_path(str(ROOT / 'scripts/capture-rune-golden.py'))
PORTAL = 'org.freedesktop.portal.Desktop'
INTERFACE = Gio.DBusNodeInfo.new_for_xml("""<node>
  <interface name="org.freedesktop.portal.FileChooser">
    <method name="OpenFile">
      <arg type="s" direction="in"/><arg type="s" direction="in"/>
      <arg type="a{sv}" direction="in"/><arg type="o" direction="out"/>
    </method>
    <method name="SaveFile">
      <arg type="s" direction="in"/><arg type="s" direction="in"/>
      <arg type="a{sv}" direction="in"/><arg type="o" direction="out"/>
    </method>
  </interface>
</node>""").interfaces[0]


class ProxySession(golden['GoldenSession']):
    def launch_browser(self, log, *urls):
        assert self.profile.parent == self.runtime.parent
        (self.profile / 'config/DerpBirdProxy.json').unlink()
        self.backup = self.runtime / 'fixture.bak'
        self.export = self.runtime / 'export.bak'
        self.fixture = {
            'schemaVersion': 2, '-startupProfileName': 'direct', '-confirmDeletion': False,
            '+proxy': {'name': 'proxy', 'profileType': 'FixedProfile',
                       'fallbackProxy': {'scheme': 'http', 'host': '127.0.0.1', 'port': 8080}},
            '+auto': {'name': 'auto', 'profileType': 'SwitchProfile', 'defaultProfileName': 'direct',
                      'rules': [{'condition': {'conditionType': 'HostWildcardCondition', 'pattern': f'*.site{i}.test'},
                                 'profileName': 'proxy'} for i in range(846)]},
        }
        self.backup.write_text(json.dumps(self.fixture))
        self.env['GIO_USE_VFS'] = 'local'
        daemon = subprocess.Popen(['dbus-daemon', '--session', '--nofork', '--print-address=1'],
                                  stdout=subprocess.PIPE, text=True, env=self.env, start_new_session=True)
        cleanup.callback(golden['stop_process'], daemon)
        address = daemon.stdout.readline().strip()
        assert address.startswith('unix:')
        self.env['DBUS_SESSION_BUS_ADDRESS'] = address
        bus = Gio.DBusConnection.new_for_address_sync(address, Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT |
                                                       Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION, None, None)
        cleanup.callback(bus.close_sync, None)

        def handle(conn, sender, path, interface, method, params, invocation):
            opts = params.unpack()[2]
            assert not opts.get('multiple')
            package = self.backup if method == 'OpenFile' else self.export
            request = '/org/freedesktop/portal/desktop/request/' + sender[1:].replace('.', '_') + '/' + opts['handle_token']
            invocation.return_value(GLib.Variant('(o)', (request,)))
            conn.emit_signal(sender, request, 'org.freedesktop.portal.Request', 'Response',
                             GLib.Variant('(ua{sv})', (0, {'uris': GLib.Variant('as', [package.as_uri()])})))

        registration = bus.register_object('/org/freedesktop/portal/desktop', INTERFACE, handle, None, None)
        cleanup.callback(bus.unregister_object, registration)
        result = bus.call_sync('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus',
                               'RequestName', GLib.Variant('(su)', (PORTAL, 4)), None, 0, 3000, None)
        assert result.unpack() == (1,)
        super().launch_browser(log, *urls)


def check(session):
    session.cmd(type='shell.set-chrome-layout', layout={'preset': 'sidebar', 'side': 'left', 'address': 'top'}, scope='global')
    time.sleep(.5)
    session.click_xy(1194, 20)
    session.shot('switcher')
    session.click_xy(1130, 72)
    session.shot('editor')

    def settings():
        return session.rpc({'type': 'proxy.get'})

    def portal():
        for _ in range(60):
            while GLib.MainContext.default().iteration(False):
                pass
            time.sleep(.015)

    initial = settings()
    assert initial['revision'] == 0
    assert not session.snap().get('dialog')
    session.click_xy(847, 434)
    session.keys('Work')
    session.shot('create')
    session.click_xy(839, 492)
    session.click_xy(862, 267)
    session.shot('server')
    session.keys('-k', 'Escape')
    time.sleep(.2)
    session.keys('-k', 'Escape')
    time.sleep(.2)
    session.shot('draft')
    session.click_xy(689, 495)
    assert settings() == initial
    session.click_xy(1194, 20)
    session.click_xy(1130, 72)
    session.click_xy(415, 434)
    portal()
    session.shot('imported')
    assert settings() == initial
    session.click_xy(840, 526)
    wait_for(lambda: settings()['revision'] == 1, 4)
    assert settings()['options'] == session.fixture
    session.click_xy(681, 500)
    session.shot('export-confirm')
    session.click_xy(840, 442)
    portal()
    assert json.loads(session.export.read_text()) == session.fixture
    assert session.export.stat().st_mode & 0o777 == 0o600
    session.click_xy(863, 436)
    session.shot('rules')
    session.click_xy(410, 673)
    session.click_xy(864, 322)
    session.shot('second-page-rule')
    session.click_xy(518, 374)
    session.keys('-k', 'End')
    session.keys('z')
    session.click_xy(848, 556)
    session.shot('updated-rule')
    session.click_xy(861, 670)
    assert settings()['options'] == session.fixture
    session.click_xy(840, 527)
    wait_for(lambda: settings()['revision'] == 2, 4)
    session.fixture['+auto']['rules'][40]['condition']['pattern'] += 'z'
    assert settings()['options'] == session.fixture
    saved = json.loads((session.profile / 'config/DerpBirdProxy.json').read_text())
    assert saved == settings()
    session.keys('-k', 'Escape')
    # Synthetic legacy profile. Clear the inherited login in the actual form.
    time.sleep(.25)
    saved['options']['+proxy']['auth'] = {'all': {'username': 'fixture', 'password': 'synthetic'}}
    session.rpc({'type': 'proxy.replace', **saved})
    session.click_xy(1194, 20)
    session.click_xy(1130, 72)
    session.click_xy(862, 372)
    session.click_xy(862, 267)
    assert not session.snap().get('dialog')
    for y in (470, 540):
        session.click_xy(520, y)
        session.shortcut('a')
        session.keys('-k', 'BackSpace')
    session.click_xy(838, 601)
    session.click_xy(862, 580)
    session.click_xy(838, 526)
    wait_for(lambda: settings()['revision'] == 4, 4)
    assert settings()['options'] == session.fixture
    session.keys('-k', 'Escape')
    print('Draft discard, import, export, paging, edit, persistence and clearing inherited auth passed.')


if __name__ == '__main__':
    browser = golden['test_browser'](__doc__)
    out = ROOT / 'artifacts' / ('rune-proxy-editor-' + time.strftime('%Y%m%d-%H%M%S'))
    print(out)
    with ExitStack() as cleanup:
        server = golden['GoldenFixtureServer']()
        cleanup.callback(server.stop)
        with ProxySession(out, browser, server.start(), 'rune') as session:
            check(session)
