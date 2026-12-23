#!/usr/bin/env python3
"""Exercise the Rune window with a disposable profile and a private Wayland seat."""
import argparse
import base64
import io
import json
import os
import runpy
import subprocess
import time

from pathlib import Path

from PIL import Image, ImageChops

from build_config import ROOT, engine_build
from desktop_perf_harness import wait_for

golden = runpy.run_path(str(ROOT / 'scripts/capture-rune-golden.py'))


class WindowSession(golden['GoldenSession']):
    def launch_browser(self, log, *urls):
        self.selection = self.out / 'selection.png'
        # Record the folder handed to the desktop without opening the user's file manager.
        self.opened = self.out / 'opened-directory'
        opener = self.runtime / 'xdg-open'
        opener.write_text('#!/bin/sh\nprintf "%s" "$1" > "$RUNE_TEST_OPENED"\n')
        opener.chmod(0o700)
        self.env.update(PATH=str(self.runtime) + os.pathsep + self.env['PATH'], RUNE_TEST_OPENED=str(self.opened))
        super().launch_browser(log, '--screenshot-path', self.selection, *urls)


def check_dialogs(session, context):
    def dialog(kind):
        wait_for(lambda: (session.snap().get('dialog') or {}).get('kind') == kind, 4)
    def closed():
        wait_for(lambda: not session.snap().get('dialog'), 4)
    for theme in ['dark', 'light']:
        session.cmd(type='shell.set-appearance', theme=theme, alwaysClose=True)
        session.conn.evaluate(context, """(setTimeout(() => {
            window.response = prompt('Name this document', 'Draft')
        }, 50), true)""")
        dialog('prompt')
        session.shortcut('a')
        session.keys('Example')
        session.shot(theme + '-prompt')
        session.keys('-k', 'Return')
        closed()
        wait_for(lambda: session.conn.evaluate(context, "window.response === 'Example'"), 3)
        session.conn.evaluate(context, """(setTimeout(() => {
            window.answer = confirm('Discard changes?')
        }, 50), true)""")
        dialog('confirm')
        confirm = Image.open(session.shot(theme + '-confirm')).convert('RGB')
        x, y = confirm.width // 2 - 180, confirm.height // 2 + 10
        assert (confirm.getpixel((x, y))[0] > 128) == (theme == 'light')
        session.click_xy(x, y)
        checked = Image.open(session.shot(theme + '-checked')).convert('RGB')
        assert checked.getpixel((x - 4, y)) != confirm.getpixel((x - 4, y))
        session.click_xy(x, y)
        session.keys('-k', 'Escape')
        closed()
        wait_for(lambda: session.conn.evaluate(context, 'window.answer === false'), 3)
        session.cmd(type='tab.bookmark', tabId=session.snap()['activeTabId'])
        dialog('bookmark')
        session.shot(theme + '-bookmark')
        session.keys('-k', 'Escape')
        closed()
        session.cmd(type='page.screenshot')
        capture = wait_for(lambda: session.snap().get('pageCapture'), 4)
        session.shot(theme + '-toolbar')
        center = capture['x'] + capture['width'] / 2
        y = capture['y'] + 44
        session.click_xy(center + 214, y)
        wait_for(lambda: 'pageCapture' not in session.snap(), 3)
        assert not session.selection.exists()
    session.cmd(type='shell.set-appearance', theme='dark', alwaysClose=True)


def check_auth(session):
    context = next(t['context'] for t in session.snap()['tabs'] if t['active'])
    session.conn.evaluate(context, """(setTimeout(() => location.href = '/sign-in', 50), true)""")
    wait_for(lambda: (session.snap().get('dialog') or {}).get('kind') == 'http-auth', 6)
    session.shot('sign-in')
    session.keys('sample')
    session.keys('-k', 'Tab')
    session.keys('fixture')
    session.shot('sign-in-filled')
    session.keys('-k', 'Return')
    wait_for(lambda: not session.snap().get('dialog'), 3)
    wait_for(lambda: session.conn.evaluate(context, "document.title === 'sign-in'"), 5)
    print('Sign-in passed')


def check_frame(session, context):
    sock = str(next(session.runtime.glob('sway-ipc.*.sock')))

    def sway(*args):
        return json.loads(subprocess.check_output(['swaymsg', '-s', sock, '-r', *args], env=session.env, timeout=4))

    def rect():
        workspaces = [node for output in sway('-t', 'get_tree')['nodes'] for node in output['nodes']]
        return next(node['rect'] for ws in workspaces for node in ws['floating_nodes'] if node['focused'])

    def drag(x, y, dx, dy):
        session.pointer.move(x, y)
        time.sleep(.04)
        session.pointer.button(True)
        try:
            time.sleep(.06)
            for step in range(1, 7):
                session.pointer.move(x + dx * step // 6, y + dy * step // 6)
                time.sleep(.025)
        finally:
            session.pointer.button(False)

    # Sway has no compositor border in this fixture. Only the client's
    # xdg_toplevel requests can start the two gestures.
    sway('seat seat0 hide_cursor 0')
    sway('floating enable, resize set 880 560, move position 100 80')
    wait_for(lambda: session.conn.evaluate(context, 'innerWidth === 880'), 3)
    before = rect()
    drag(before['x'] + 877, before['y'] + 557, 90, 60)
    wait_for(lambda: session.conn.evaluate(context, 'innerWidth === 970'), 3)
    sized = rect()
    assert (sized['width'], sized['height']) == (970, 620), sized
    drag(sized['x'] + 450, sized['y'] + 18, 90, 60)
    moved = rect()
    assert moved['x'] > sized['x'] + 50 and moved['y'] > sized['y'] + 30, moved
    assert (moved['width'], moved['height']) == (970, 620), moved
    assert len(session.snap()['tabs']) == 1
    sway('floating disable')
    sway('seat seat0 hide_cursor 100')
    wait_for(lambda: session.conn.evaluate(context, 'innerWidth === initialViewport[0] && innerHeight === initialViewport[1]'), 3)


def check(session):
    # A late resize can hide an initial 0×0 viewport from screenshot checks.
    initial = next(t['context'] for t in session.snap()['tabs'] if t['active'])
    assert session.conn.evaluate(initial, """window.initialViewport?.[0] > 0 &&
        initialViewport[1] > 0 && initialViewport[2] === 'visible' &&
        initialViewport[0] === innerWidth && initialViewport[1] === innerHeight""")
    check_frame(session, initial)

    def frame(name, samples=()):
        # Let any hover/placement animation finish before comparing the two paths.
        path = session.shot(name, .55)
        rendered = Image.open(path).convert('RGB')
        capture = session.rpc({'type': 'automation.screenshot'})
        native = Image.open(io.BytesIO(base64.b64decode(capture['data']))).convert('RGB')
        assert rendered.size == native.size
        difference = ImageChops.difference(rendered, native)
        if difference.getbbox():
            native.save(path.with_stem(name + '-native'))
            raise AssertionError((name, difference.getbbox()))
        for point, expected in samples:
            assert rendered.getpixel(point) == expected, (name, point, rendered.getpixel(point))

    def active(tab):
        wait_for(lambda: session.snap()['activeTabId'] == tab, 3)

    css = "html, body { background-color: #123456 !important; }"
    item = dict(id='sample', name='Sample style', enabled=False, source=css,
                sections=[dict(conditions=[{'type': 'url-prefix', 'value': session.base_url}], css=css)])
    session.rpc(dict(type='styles.replace', items=[item], revision=0))
    session.click_xy(1258, 58)
    time.sleep(.3)
    session.click_xy(1080, 406)
    frame('page-styles')
    session.click_xy(1130, 161)
    wait_for(lambda: session.rpc(dict(type='sources.page'))['styles'][0]['enabled'], 3)
    frame('style-applied', [((700, 500), (18, 52, 86))])
    session.click_xy(1130, 161)
    wait_for(lambda: not session.rpc(dict(type='sources.page'))['styles'][0]['enabled'], 3)
    session.keys('-k', 'Escape')
    time.sleep(.3)

    notes = session.snap()['activeTabId']
    clean_page = Image.open(session.shot('before-report')).convert('RGB')
    session.click_xy(337, 58)
    site = wait_for(lambda: session.snap().get('dialog'), 3)
    assert site['kind'] == 'site-settings' and '127.0.0.1' in site['title'], site
    frame('site-settings')

    def autoplay():
        rows = (session.snap().get('dialog') or {}).get('rows', [])
        return next((row['value'] for row in rows if row['key'] == 'autoplay'), None)

    session.click_xy(815, 520)
    def describe():
        dialog = session.snap().get('dialog') or {}
        return dialog if dialog.get('kind') == 'website-report' and dialog['canIncludeLayout'] and dialog['canIncludeGraphics'] else None

    draft = wait_for(describe, 5)
    options = ['includeImage', 'includeLayout', 'includeGraphics']
    assert not any(draft[key] for key in options)
    session.keys('Missing text')
    session.shot('report-description')
    for y in (439, 468, 498):
        session.click_xy(440, y)
    selected = Image.open(session.shot('report-selected')).convert('RGB')
    assert describe()
    session.click_xy(810, 580)  # Review, never Send
    review = wait_for(lambda: session.snap().get('dialog'), 3)
    assert review['kind'] == 'website-report-review' and review['hasImage']
    assert review['includeLayout'] and review['includeGraphics']
    assert review['message'] == session.base_url + '/Notes' and 'reportImage' not in review
    result = Image.open(session.shot('report-review')).convert('RGB')
    # The visible preview must match the page, excluding browser chrome and dialog.
    assert result.getpixel((640, 280)) == clean_page.getpixel((640, 590))
    try:
        session.rpc({'type': 'automation.screenshot'})
    except RuntimeError as error:
        assert 'before capturing' in str(error)
    else:
        raise AssertionError('Window screenshot exposed private report details')
    session.click_xy(344, 699)
    edited = wait_for(describe, 4)
    assert all(edited[key] for key in options) and 'value' not in edited
    restored = Image.open(session.shot('report-edited')).convert('RGB')
    # Compare typed text and selected options, excluding the blinking caret.
    for rect in [(443, 290, 516, 316), (431, 420, 680, 510)]:
        assert not ImageChops.difference(selected.crop(rect), restored.crop(rect)).getbbox(), rect
    for y in (439, 468, 498):
        session.click_xy(440, y)
    assert describe()
    session.click_xy(810, 580)
    review = wait_for(lambda: session.snap().get('dialog'), 3)
    assert review['kind'] == 'website-report-review'
    assert not review['hasImage'] and not review['includeLayout'] and not review['includeGraphics']
    session.shot('report-no-attachments')
    session.keys('-k', 'Escape')
    wait_for(lambda: not session.snap().get('dialog'), 3)
    session.click_xy(337, 58)
    wait_for(lambda: autoplay() == 'Default', 3)
    session.click_xy(686, 310)
    wait_for(lambda: autoplay() == 'Block', 3)
    session.keys('-k', 'Escape')
    wait_for(lambda: not session.snap().get('dialog'), 3)
    session.click_xy(337, 58)
    wait_for(lambda: autoplay() == 'Block', 3)
    frame('site-custom')
    session.click_xy(814, 445)
    wait_for(lambda: autoplay() == 'Default', 3)
    session.cmd(type='tab.navigate', tabId=notes, url=session.base_url + '/Notes?site-check')
    wait_for(lambda: not session.snap().get('dialog'), 4)
    wait_for(lambda: any(t['title'] == 'Notes' and not t['loading'] for t in session.snap()['tabs']), 5)
    session.click_xy(337, 58)
    wait_for(lambda: autoplay() == 'Default', 3)
    session.cmd(type='tab.create', url=session.base_url + '/Docs', private=False)
    docs = wait_for(lambda: next((t['id'] for t in session.snap()['tabs'] if t['title'] == 'Docs'), None))
    assert not session.snap().get('dialog')
    session.cmd(type='tab.split', tabId=docs, targetId=notes, edge='right')
    session.pointer.move(350, 350)
    left, right = (36, 41, 46), (31, 38, 44)
    frame('horizontal', [((350, 400), left), ((950, 400), right)])
    session.click_xy(350, 400)
    active(notes)
    session.click_xy(950, 400)
    active(docs)
    session.cmd(type='split.switch', tabId=docs)
    session.cmd(type='split.resize', tabId=docs, ratio=.4)
    frame('vertical', [((650, 310), left), ((650, 720), right)])
    session.click_xy(650, 310)
    active(notes)
    session.cmd(type='tab.pin', tabId=docs, value=True)
    assert session.snap()['splits'] == []
    session.shortcut('Tab')
    active(docs)
    session.shortcut('d')
    wait_for(lambda: session.snap().get('dialog', {}).get('kind') == 'bookmark', 3)
    session.keys('-k', 'Escape')
    wait_for(lambda: not session.snap().get('dialog'), 3)
    session.keys('-k', 'F12')
    frame('tools')
    session.click_xy(1234, 94)
    session.click_xy(1217, 139)
    frame('docked')
    subprocess.run(['swaymsg', '-s', str(next(session.runtime.glob('sway-ipc.*.sock'))),
                    'output', 'HEADLESS-1', 'resolution', '1600x900'], env=session.env, check=True)
    session.pointer.extent = [1600, 900]
    frame('resized')
    session.keys('-k', 'F12')
    frame('closed', [((900, 750), right)])
    session.shortcut('t')
    wait_for(lambda: len(session.snap()['tabs']) == 3, 3)
    session.keys(session.base_url + '/Release', '-k', 'Return')
    wait_for(lambda: any(t['title'] == 'Release' and t['active'] for t in session.snap()['tabs']), 5)
    frame('navigation', [((900, 750), (42, 36, 40))])
    session.click_xy(800, 450, 'right')
    wait_for(lambda: session.snap().get('pageContextMenu'), 3)
    frame('page-menu')
    session.keys('-k', 'Escape')
    wait_for(lambda: not session.snap().get('pageContextMenu'), 3)
    context = next(t['context'] for t in session.snap()['tabs'] if t['active'])
    session.conn.evaluate(context, """(() => {
        let select = document.createElement('select')
        select.id = 'fixture'
        select.innerHTML = '<option>First</option><option>Second</option>'
        select.style = 'position:fixed;left:300px;top:200px;width:180px;height:40px'
        document.body.append(select)
        return true
    })()""")
    session.click_xy(400, 300)
    wait_for(lambda: session.snap().get('pageSelectDropdown'), 3)
    frame('select')
    session.keys('-k', 'Down', '-k', 'Return')
    wait_for(lambda: session.conn.evaluate(context, 'document.getElementById("fixture").value') == 'Second', 3)
    session.conn.evaluate(context, """(() => {
        let input = document.createElement('input')
        input.id = 'editor'
        input.style = 'position:fixed;left:300px;top:270px;width:180px;height:40px'
        input.ondblclick = () => document.body.dataset.click = 'double'
        document.body.append(input)
        let button = document.createElement('button')
        button.style = 'position:fixed;left:300px;top:330px;width:180px;height:40px'
        button.textContent = 'Fullscreen'
        button.onclick = () => document.documentElement.requestFullscreen()
        document.body.append(button)
        return true
    })()""")
    session.click_xy(400, 370)
    session.click_xy(400, 370)
    wait_for(lambda: session.conn.evaluate(context, 'document.body.dataset.click') == 'double', 3)
    session.keys('abcd', '-k', 'Left', '-k', 'BackSpace', '-k', 'Home', '-k', 'Delete')
    wait_for(lambda: session.conn.evaluate(context, 'document.getElementById("editor").value') == 'bd', 3)
    session.keys('-k', 'F11')
    wait_for(lambda: session.snap()['fullscreen'], 4)
    frame('fullscreen', [((120, 10), (42, 36, 40))])
    session.keys('-k', 'Escape')
    wait_for(lambda: not session.snap()['fullscreen'], 4)
    session.click_xy(400, 430)
    wait_for(lambda: session.snap().get('fullscreenHost') == '127.0.0.1' and session.snap()['fullscreen'], 4)
    frame('page-fullscreen')
    session.keys('-k', 'Escape')
    wait_for(lambda: not session.snap()['fullscreen'] and session.conn.evaluate(context, 'document.fullscreenElement === null'), 4)
    session.conn.evaluate(context, """(() => {
        let button = document.querySelector('button:last-child')
        button.onclick = () => document.body.requestPointerLock()
        document.addEventListener('mousemove', e => {
            if (document.pointerLockElement && e.movementX) document.body.dataset.moved = 'yes'
        })
        return true
    })()""")
    session.click_xy(400, 430)
    wait_for(lambda: session.conn.evaluate(context, 'document.pointerLockElement === document.body'), 4)
    assert session.snap()['pointerLocked']
    frame('pointer-locked')
    # zwlr_virtual_pointer_v1.motion with wl_fixed deltas, followed by frame.
    session.pointer.send(5, 0, int(time.monotonic() * 1000) & 0xffffffff, 16 * 256, 0)
    session.pointer.send(5, 4)
    wait_for(lambda: session.conn.evaluate(context, 'document.body.dataset.moved') == 'yes', 3)
    session.keys('-k', 'Escape')
    wait_for(lambda: not session.snap()['pointerLocked'] and session.conn.evaluate(context, 'document.pointerLockElement === null'), 4)
    check_dialogs(session, context)
    session.conn.evaluate(context, """(window.onbeforeunload = event => {
        event.preventDefault(); event.returnValue = true
    }, true)""")
    session.click_xy(840, 540)
    session.cmd(type='window.close')
    wait_for(lambda: (session.snap().get('dialog') or {}).get('kind') == 'window-close', 4)
    session.shot('close-window')
    session.keys('-k', 'Escape')
    wait_for(lambda: not session.snap().get('dialog'), 3)
    assert session.conn.evaluate(context, '(window.onbeforeunload = null, true)')
    session.cmd(type='page.screenshot')
    wait_for(lambda: session.snap().get('pageCapture'), 4)
    session.keys('-k', 'Escape')
    wait_for(lambda: 'pageCapture' not in session.snap(), 3)
    assert not session.selection.exists()
    before = Image.open(session.shot('before-selection', .5)).convert('RGB')
    session.cmd(type='page.screenshot')
    wait_for(lambda: session.snap().get('pageCapture'), 4)
    time.sleep(.3)
    session.pointer.move(300, 240)
    session.pointer.button(True)
    time.sleep(.08)
    session.pointer.move(450, 340)
    time.sleep(.08)
    session.pointer.move(600, 440)
    preview = Image.open(session.shot('select-area', .3)).convert('RGB')
    session.pointer.button(False)
    wait_for(lambda: session.selection.exists() and session.selection.stat().st_size, 5)
    region = Image.open(session.selection).convert('RGB')
    inside = (305, 245, 595, 435)
    assert not ImageChops.difference(preview.crop(inside), before.crop(inside)).getbbox(), 'Missing selection preview'
    assert preview.getpixel((300, 330)) != before.getpixel((300, 330))
    assert region.size == (300, 200), region.size
    assert not ImageChops.difference(region, before.crop((300, 240, 600, 440))).getbbox()
    wait_for(lambda: (session.snap().get('dialog') or {}).get('kind') == 'download', 4)
    session.shot('saved-file')
    session.keys('-k', 'Return')
    wait_for(lambda: session.opened.exists() and session.opened.read_text() == str(session.out), 4)
    check_auth(session)
    print('Rune window checks passed')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--browser', type=Path, default=engine_build() / 'bin/ladybird')
    args = parser.parse_args()
    server = golden['GoldenFixtureServer']()
    out = ROOT / 'artifacts' / ('rune-window-' + time.strftime('%Y%m%d-%H%M%S'))
    try:
        with WindowSession(out, args.browser.resolve(), server.start(), 'rune') as session:
            check(session)
    finally:
        server.stop()
