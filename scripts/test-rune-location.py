#!/usr/bin/env python3
"""Exercise location permissions and indicators with a private XDG portal."""
import argparse
from contextlib import ExitStack
from pathlib import Path
import runpy
import subprocess
import time

from gi.repository import Gio, GLib

from build_config import ROOT, engine_build
from desktop_perf_harness import wait_for

golden = runpy.run_path(str(ROOT / 'scripts/capture-rune-golden.py'))
PORTAL = 'org.freedesktop.portal.Desktop'
PATH = '/org/freedesktop/portal/desktop'
LOCATION = 'org.freedesktop.portal.Location'
INTERFACE = Gio.DBusNodeInfo.new_for_xml("""<node>
  <interface name="org.freedesktop.portal.Location">
    <method name="CreateSession">
      <arg type="a{sv}" direction="in"/><arg type="o" direction="out"/>
    </method>
    <method name="Start">
      <arg type="o" direction="in"/><arg type="s" direction="in"/>
      <arg type="a{sv}" direction="in"/><arg type="o" direction="out"/>
    </method>
  </interface>
</node>""").interfaces[0]


class LocationSession(golden['GoldenSession']):
    def launch_browser(self, log, *urls):
        self.env['GIO_USE_VFS'] = 'local'
        daemon = subprocess.Popen(['dbus-daemon', '--session', '--nofork', '--print-address=1'],
                                  stdout=subprocess.PIPE, text=True, env=self.env, start_new_session=True)
        self.cleanup.callback(golden['stop_process'], daemon)
        address = daemon.stdout.readline().strip()
        assert address.startswith('unix:')
        self.env['DBUS_SESSION_BUS_ADDRESS'] = address
        bus = Gio.DBusConnection.new_for_address_sync(address, Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT |
                                                       Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION, None, None)
        self.cleanup.callback(bus.close_sync, None)
        self.calls = []

        def handle(conn, sender, path, interface, method, params, invocation):
            self.calls.append(method)
            opts = params.unpack()[-1]
            client = sender[1:].replace('.', '_')
            if method == 'CreateSession':
                session = f"{PATH}/session/{client}/{opts['session_handle_token']}"
                invocation.return_value(GLib.Variant('(o)', (session,)))
                return
            assert method == 'Start'
            session = params.unpack()[0]
            request = f"{PATH}/request/{client}/{opts['handle_token']}"
            invocation.return_value(GLib.Variant('(o)', (request,)))
            conn.emit_signal(sender, request, 'org.freedesktop.portal.Request', 'Response',
                             GLib.Variant('(ua{sv})', (0, {})))
            coords = {'Latitude': GLib.Variant('d', 1.25), 'Longitude': GLib.Variant('d', 2.5),
                      'Accuracy': GLib.Variant('d', 3.75)}
            conn.emit_signal(sender, PATH, LOCATION, 'LocationUpdated', GLib.Variant('(oa{sv})', (session, coords)))

        registration = bus.register_object(PATH, INTERFACE, handle, None, None)
        self.cleanup.callback(bus.unregister_object, registration)
        result = bus.call_sync('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus',
                               'RequestName', GLib.Variant('(su)', (PORTAL, 4)), None, 0, 3000, None)
        assert result.unpack() == (1,)
        super().launch_browser(log, *urls)


def check(session):
    context = session.snap()['tabs'][0]['context']

    def js(code):
        return session.conn.evaluate(context, code)

    js("""(() => {
        document.body.innerHTML = '<button style="position:fixed;inset:0">Test location</button>';
        document.querySelector('button').onclick = () => {
            window.watch = navigator.geolocation.watchPosition(
                ({coords}) => window.result = [coords.latitude, coords.longitude, coords.accuracy].join(','),
                e => window.problem = e.message);
        };
        return true;
    })()""")
    time.sleep(0.2)
    session.click_xy(700, 400)
    prompt = wait_for(lambda: session.snap().get('dialog'), 5)
    assert prompt['kind'] == 'permission' and prompt['title'] == 'Allow location access?', prompt
    session.shot('location-prompt')
    assert not session.calls
    session.click_xy(640, 354)

    def update():
        while GLib.MainContext.default().iteration(False):
            pass
        assert not js("window.problem || ''"), js("window.problem")
        return js("window.result || ''")

    assert wait_for(update, 6) == '1.25,2.5,3.75'
    assert session.calls == ['CreateSession', 'Start']
    assert session.snap()['tabs'][0]['usingLocation'] and session.snap()['windowInfo']['usingLocation']
    session.shot('watch')
    js('navigator.geolocation.clearWatch(window.watch)')
    wait_for(lambda: not session.snap()['tabs'][0]['usingLocation'], 6)
    assert not session.snap()['windowInfo']['usingLocation']
    session.shot('stopped')
    print('Location portal, synthetic coordinates and watch expiry passed')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--browser', type=Path, default=engine_build() / 'bin/ladybird')
    args = parser.parse_args()
    out = ROOT / 'artifacts' / ('rune-location-' + time.strftime('%Y%m%d-%H%M%S'))
    print(out)
    server = golden['GoldenFixtureServer']()
    with ExitStack() as cleanup:
        session = LocationSession(out, args.browser.resolve(), server.start(), 'rune')
        cleanup.callback(server.stop)
        session.cleanup = cleanup
        with session:
            check(session)
