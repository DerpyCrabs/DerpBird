#!/usr/bin/env python3
"""Exercise video wake locks with a private D-Bus service and headless Wayland."""
import base64
from contextlib import ExitStack
import json
import runpy
from PIL import Image
import subprocess
import time

from gi.repository import Gio, GLib

from build_config import ROOT
from desktop_perf_harness import wait_for

golden = runpy.run_path(str(ROOT / 'scripts/capture-rune-golden.py'))
SERVICE = 'org.freedesktop.ScreenSaver'
INTERFACE = Gio.DBusNodeInfo.new_for_xml(f"""<node>
  <interface name="{SERVICE}">
    <method name="Inhibit">
      <arg type="s" direction="in"/><arg type="s" direction="in"/>
      <arg type="u" direction="out"/>
    </method>
    <method name="UnInhibit"><arg type="u" direction="in"/></method>
  </interface>
</node>""").interfaces[0]


class MediaSession(golden['GoldenSession']):
    def launch_browser(self, log, *urls):
        self.env['GIO_USE_VFS'] = 'local'
        daemon = subprocess.Popen(['dbus-daemon', '--session', '--nofork', '--print-address=1'],
                                  stdout=subprocess.PIPE, text=True, env=self.env, start_new_session=True)
        cleanup.callback(golden['stop_process'], daemon)
        address = daemon.stdout.readline().strip()
        assert address.startswith('unix:')
        self.env.update(DBUS_SESSION_BUS_ADDRESS=address, PULSE_SERVER='unix:' + str(self.runtime / 'no-pulse'))
        bus = Gio.DBusConnection.new_for_address_sync(address, Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT |
                                                       Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION, None, None)
        cleanup.callback(bus.close_sync, None)
        self.calls = []

        def handle(conn, sender, path, interface, method, params, invocation):
            self.calls.append((method, params.unpack()[-1]))
            invocation.return_value(GLib.Variant('(u)', (73,)) if method == 'Inhibit' else None)

        registration = bus.register_object('/org/freedesktop/ScreenSaver', INTERFACE, handle, None, None)
        cleanup.callback(bus.unregister_object, registration)
        result = bus.call_sync('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus',
                               'RequestName', GLib.Variant('(su)', (SERVICE, 4)), None, 0, 3000, None)
        assert result.unpack() == (1,)
        super().launch_browser(log, *urls)


def check_pip(session, evaluate):
    socket = str(next(session.runtime.glob('sway-ipc.*.sock')))

    def sway(*args):
        return json.loads(subprocess.check_output(['swaymsg', '-s', socket, '-r', *args], env=session.env, timeout=4))

    def find(node):
        if node.get('app_id') == 'derpbird-pip':
            return node['rect']
        for child in node.get('nodes', []) + node.get('floating_nodes', []):
            result = find(child)
            if result:
                return result

    def window():
        return find(sway('-t', 'get_tree'))

    def blue(rect, name):
        x, y = rect['x'] + rect['width']//2, rect['y'] + rect['height']//2
        session.pointer.move(x, y)
        image = Image.open(session.shot(name, .45)).convert('RGB')
        # Sample away from the center play/pause button and check both controls.
        r, g, b = image.getpixel((x - rect['width']//4, y))
        for center in (rect['x'] + 24, rect['x'] + rect['width'] - 24):
            top = rect['y'] + 14
            glyph = image.crop((center - 10, top, center + 10, top + 20))
            assert glyph.getextrema()[0][1] > 170, (name, center)
        assert b > 200 and max(r, g) < 40, (rect, r, g, b)

    # Sway tiles normal xdg toplevels by default. Keep the synthetic window
    # floating so that the test can resize it like a desktop video window.
    sway('seat seat0 hide_cursor 0')
    sway('for_window [app_id="derpbird-pip"] floating enable')
    assert evaluate('document.pictureInPictureEnabled')
    evaluate("""(() => {
        const button = document.createElement('button');
        button.textContent = 'Open video';
        button.style = 'position:fixed;left:40px;top:80px;width:180px;height:60px';
        button.onclick = () => player.requestPictureInPicture().then(pip => window.pip = pip,
            error => window.pipError = String(error));
        document.body.append(button);
        return true;
    })()""")
    for action in ('back', 'close', 'tab'):
        session.click_xy(108, 188)
        wait_for(lambda: evaluate('!!window.pipError || document.pictureInPictureElement === player'), 6)
        assert not evaluate('window.pipError || ""'), evaluate('window.pipError')
        rect = wait_for(window, 4)
        blue(rect, 'pip-' + action)
        if action == 'tab':
            return window
        if action == 'back':
            sway('[app_id="derpbird-pip"] resize set 384 216')
            wait_for(lambda: evaluate('window.pip.width === 384 && window.pip.height === 216'), 4)
            rect = window()
            blue(rect, 'pip-resized')
        session.click_xy(rect['x'] + (24 if action == 'close' else rect['width'] - 24), rect['y'] + 24)
        wait_for(lambda: not window(), 4)
        wait_for(lambda: evaluate('document.pictureInPictureElement === null'), 4)
        wait_for(lambda: evaluate('player.paused') == (action == 'close'), 4)
        if action == 'close':
            evaluate('player.play().then(() => true)')


def check(session):
    # WebContent requires a video track and an enabled audio track. Use digital silence.
    clip = subprocess.check_output(['ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', 'color=blue:s=160x90:r=10',
                                    '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono', '-t', '12',
                                    '-c:v', 'libvpx', '-c:a', 'libopus', '-f', 'webm', '-'])
    session.cmd(type='tab.create', url=session.base_url + '/Docs', private=False)
    tab = wait_for(lambda: next((t for t in session.snap()['tabs'] if t['title'] == 'Docs' and t['active']), None))

    def evaluate(js):
        return session.conn.evaluate(tab['context'], js)

    def received(count):
        while GLib.MainContext.default().iteration(False):
            pass
        return len(session.calls) >= count

    evaluate("""(() => {
        const video = document.createElement('video');
        video.muted = true;
        video.loop = true;
        video.src = 'data:video/webm;base64,%s';
        document.body.replaceChildren(video);
        window.player = video;
        return video.play().then(() => true);
    })()""" % base64.b64encode(clip).decode())
    wait_for(lambda: evaluate('player.currentTime > 0.1'), 5)
    wait_for(lambda: received(1), 4)
    evaluate('(player.pause(), true)')
    wait_for(lambda: received(2), 4)
    evaluate('player.play().then(() => true)')
    wait_for(lambda: received(3), 4)
    pip_window = check_pip(session, evaluate)
    session.cmd(type='tab.close', tabId=tab['id'])
    wait_for(lambda: not pip_window(), 4)
    wait_for(lambda: received(6), 4)
    assert session.calls == [('Inhibit', 'Playing video on 127.0.0.1'), ('UnInhibit', 73)] * 3, session.calls
    print('Video wake lock released on pause and tab close')


if __name__ == '__main__':
    browser = golden['test_browser'](__doc__)
    out = ROOT / 'artifacts' / ('rune-media-' + time.strftime('%Y%m%d-%H%M%S'))
    print(out)
    with ExitStack() as cleanup:
        server = golden['GoldenFixtureServer']()
        cleanup.callback(server.stop)
        with MediaSession(out, browser, server.start(), 'rune') as session:
            check(session)
