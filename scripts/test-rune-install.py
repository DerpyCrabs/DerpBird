#!/usr/bin/env python3
"""Exercise the unpacked browser's extension install UI with a private file portal."""
from contextlib import ExitStack
import json
import runpy
import subprocess
import time
import zipfile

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
  </interface>
</node>""").interfaces[0]


class InstallSession(golden['GoldenSession']):
    def launch_browser(self, log, *urls):
        assert self.profile.parent == self.runtime.parent
        settings = self.profile / 'config/Settings.json'
        settings.write_text(json.dumps({**json.loads(settings.read_text()), 'configVariables': {'extensions.allow_unsigned': True}}))
        package = self.runtime / 'fixture.zip'
        with zipfile.ZipFile(package, 'w') as archive:
            archive.writestr('manifest.json', json.dumps({
                'manifest_version': 2, 'name': 'Notes helper', 'version': '1.0',
                'browser_specific_settings': {'gecko': {'id': 'notes@example.test'}},
                'permissions': ['tabs', 'bookmarks'],
            }))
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
            assert method == 'OpenFile' and not opts.get('multiple')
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
    session.click_xy(1258, 20)
    session.shot('menu')
    session.click_xy(1080, 574)
    page = wait_for(lambda: next((t for t in session.snap()['tabs'] if t['url'] == 'about:extensions'), None), 5)

    def js(code):
        return session.conn.evaluate(page['context'], code)

    def dialog():
        while GLib.MainContext.default().iteration(False):
            pass
        return session.snap().get('dialog')

    wait_for(lambda: js('!!document.querySelector("#install")'), 5)
    js('(document.querySelector("#install").click(), true)')
    prompt = wait_for(dialog, 6)
    assert prompt['kind'] == 'extension-unsigned', prompt
    assert 'bookmarks' in prompt['message'] and 'unsigned' in prompt['warning']
    session.keys('-k', 'Escape')
    wait_for(lambda: not dialog(), 4)
    assert not js('document.body.innerText.includes("Notes helper")')
    js('(document.querySelector("#install").click(), true)')
    prompt = wait_for(dialog, 6)
    session.shot('install')
    session.keys('-k', 'Return')
    session.click_xy(820, 540)
    assert dialog()['id'] == prompt['id']
    session.click_xy(440, 494)
    session.shot('trusted')
    session.click_xy(820, 540)
    wait_for(lambda: not dialog(), 4)
    wait_for(lambda: js('document.body.innerText.includes("Notes helper")'), 5)
    session.shot('installed')
    print('Unsigned extension requires explicit trust and confirmation')

    opened = {}
    for name in ('history', 'bookmarks', 'settings', 'extensions') * 2:
        if name == 'history':
            session.shortcut('h')
        else:
            session.cmd(type='browser.open-page', page=name)

        def selected():
            state = session.snap()
            return next((t for t in state['tabs'] if t['url'] == 'about:' + name
                         and t['id'] == state['activeTabId']), None)

        current = wait_for(selected, 4)
        assert current['id'] == opened.setdefault(name, current['id'])
        wait_for(lambda: session.conn.evaluate(current['context'], 'document.body?.innerText.length > 10'), 5)
    assert len(session.snap()['tabs']) == 5
    print('History, bookmarks, settings and extensions reuse the existing tabs')


if __name__ == '__main__':
    browser = golden['test_browser'](__doc__)
    out = ROOT / 'artifacts' / ('rune-install-' + time.strftime('%Y%m%d-%H%M%S'))
    print(out)
    with ExitStack() as cleanup:
        server = golden['GoldenFixtureServer']()
        cleanup.callback(server.stop)
        with InstallSession(out, browser, server.start(), 'rune') as session:
            check(session)
