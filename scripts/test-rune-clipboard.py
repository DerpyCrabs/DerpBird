#!/usr/bin/env python3
"""Exercise physical keys and a second Wayland clipboard client in isolated Sway."""
import argparse
import array
import os
from pathlib import Path
import runpy
import socket
import struct
import subprocess
import time

from build_config import ROOT, engine_build

golden = runpy.run_path(str(ROOT / 'scripts/capture-rune-golden.py'))


class Keyboard:
    """wtype synthesizes keysyms. Use the same physical key with two XKB groups."""

    def __init__(self, session):
        self.socket = socket.socket(socket.AF_UNIX)
        self.socket.settimeout(5)
        self.socket.connect(str(session.runtime / session.env['WAYLAND_DISPLAY']))
        self.send(1, 1, 2)
        self.send(1, 0, 3)
        globals_by_name = {}
        while True:
            obj, header = struct.unpack('<II', self.socket.recv(8, socket.MSG_WAITALL))
            payload = self.socket.recv((header >> 16) - 8, socket.MSG_WAITALL)
            if obj == 3:
                break
            if obj == 2 and header & 65535 == 0:
                name, length = struct.unpack_from('<II', payload)
                globals_by_name[payload[8:8 + length - 1]] = name
        for obj, interface in [(4, b'zwp_virtual_keyboard_manager_v1'), (5, b'wl_seat')]:
            length = len(interface) + 1
            self.send(2, 0, globals_by_name[interface], length,
                      *struct.unpack('<' + 'I' * ((length+3)//4), interface + bytes(1 + (-length % 4))), 1, obj)
        self.send(4, 0, 5, 6)
        keymap = subprocess.check_output(['xkbcli', 'compile-keymap', '--layout', 'us,ru'], env=session.env) + b'\0'
        fd = os.memfd_create('test-keymap')
        try:
            os.write(fd, keymap)
            self.socket.sendmsg([struct.pack('<IIII', 6, 16 << 16, 1, len(keymap))],
                                [(socket.SOL_SOCKET, socket.SCM_RIGHTS, array.array('i', [fd]))])
        finally:
            os.close(fd)
        time.sleep(0.15)

    def send(self, obj, opcode, *args):
        self.socket.sendall(struct.pack('<II' + 'I'*len(args), obj, ((8+4*len(args)) << 16) | opcode, *args))

    def shortcut(self, code, group):
        self.send(6, 2, 4, 0, 0, group)
        for down in (1, 0):
            self.send(6, 1, int(time.monotonic() * 1000) & 0xffffffff, code, down)
            time.sleep(0.04)
        self.send(6, 2, 0, 0, 0, group)
        time.sleep(0.15)


def check(session):
    keyboard = Keyboard(session)
    url = (session.base_url + '/Notes').encode()
    failed = []
    def paste():
        return subprocess.run(['wl-paste', '--no-newline'], env=session.env, timeout=3,
                              stdout=subprocess.PIPE, stderr=subprocess.DEVNULL).stdout

    try:
        for group, layout in enumerate(('us', 'ru')):
            for selection in ('ctrl-l', 'single-click', 'double-click', 'page'):
                session.click_xy(700, 400)
                subprocess.run(['wl-copy', '--type', 'text/plain'], input=b'old-fixture', env=session.env, check=True, timeout=3)
                assert paste() == b'old-fixture'
                if selection == 'ctrl-l':
                    keyboard.shortcut(38, group)
                elif selection.endswith('-click'):
                    session.pointer.move(640, 58)
                    for _ in range(1 if selection == 'single-click' else 2):
                        session.pointer.button(True)
                        time.sleep(0.04)
                        session.pointer.button(False)
                        time.sleep(0.06)
                else:
                    keyboard.shortcut(30, group)
                session.shot(layout + '-' + selection, 0.2)
                keyboard.shortcut(46, group)
                data = paste()
                success = b'Notes' in data and b'golden' in data if selection == 'page' else data == url
                print(layout, selection, 'PASS' if success else 'FAIL', flush=True)
                if not success:
                    failed.append((layout, selection))
        assert not failed, failed
    finally:
        keyboard.socket.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--browser', type=Path, default=engine_build() / 'bin/ladybird')
    args = parser.parse_args()
    print('Clipboard test browser', args.browser.resolve())
    server = golden['GoldenFixtureServer']()
    out = ROOT / 'artifacts' / ('rune-clipboard-' + time.strftime('%Y%m%d-%H%M%S'))
    try:
        with golden['GoldenSession'](out, args.browser.resolve(), server.start(), 'rune') as session:
            check(session)
    finally:
        server.stop()
