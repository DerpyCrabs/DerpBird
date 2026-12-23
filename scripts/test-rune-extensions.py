#!/usr/bin/env python3
"""Exercise the browser's real WebExtension API on local fixture tabs."""
import json
import runpy
import time

from PIL import Image

from build_config import ROOT
from desktop_perf_harness import wait_for

golden = runpy.run_path(str(ROOT / 'scripts/capture-rune-golden.py'))


class ExtensionSession(golden['GoldenSession']):
    def launch_browser(self, log, *urls):
        directory = self.runtime / 'fixture-extension'
        directory.mkdir()
        (directory / 'manifest.json').write_text(json.dumps({
            'manifest_version': 2, 'name': 'Rune window fixture', 'version': '1.0',
            'browser_action': {'default_popup': 'popup.html', 'default_icon': 'icon.png'},
            'sidebar_action': {'default_panel': 'sidebar.html', 'default_title': 'Reading list'},
            'commands': {
                '_execute_browser_action': {'suggested_key': 'Alt+Shift+P'},
                '_execute_sidebar_action': {'suggested_key': 'Alt+Shift+S'},
            },
            'permissions': ['tabs', 'sessions'],
            'background': {'scripts': ['background.js']},
            'content_scripts': [{'matches': ['http://127.0.0.1/*'], 'js': ['content.js']}],
        }))
        Image.new('RGB', (32, 32), '#129a77').save(directory / 'icon.png')
        for panel in ('popup', 'sidebar'):
            (directory / f'{panel}.html').write_text(f"""
                <!doctype html><style>
                body {{margin:0; width:280px; height:160px; background:#123456; color:white; font:16px sans-serif}}
                p {{margin:0; padding:24px}}
                </style><p>Extension {panel}</p><script src="panel.js"></script>
            """)
        (directory / 'panel.js').write_text("""
            document.onclick = () => document.body.style.background = '#127856';
            document.onkeydown = e => {
                if (e.key === 'k') document.body.style.background = '#9b1876';
            };
        """)
        (directory / 'content.js').write_text("""
            if (location.href === %s) {
                window.addEventListener('message', async event => {
                    if (event.source !== window || !event.data.runeTest) return;
                    try {
                        const result = await browser.runtime.sendMessage(event.data.runeTest);
                        document.body.dataset.result = JSON.stringify({result});
                    } catch (error) {
                        document.body.dataset.result = JSON.stringify({error: String(error)});
                    }
                });
                document.body.dataset.ready = 'yes';
            }
        """ % json.dumps(self.base_url + '/Notes'))
        (directory / 'background.js').write_text("""
            browser.runtime.onMessage.addListener(async (action, sender) => {
                const tab = sender.tab;
                const tabs = await browser.tabs.query({windowId: tab.windowId});
                const other = tabs.find(t => t.id !== tab.id);
                switch (action) {
                    case 'list': return browser.windows.getAll({populate: true});
                    case 'activate': return browser.tabs.update(tab.id, {active: true});
                    case 'pin': return browser.tabs.update(other.id, {pinned: true});
                    case 'unpin': return browser.tabs.update(other.id, {pinned: false});
                    case 'move': return browser.tabs.move(tab.id, {index: 0});
                    case 'closed': return browser.sessions.getRecentlyClosed();
                    case 'restore': return browser.sessions.restore();
                    case 'new': return browser.windows.create({url: %s});
                    case 'remove': {
                        const second = (await browser.windows.getAll()).find(w => w.id !== tab.windowId);
                        await browser.windows.remove(second.id);
                        return true;
                    }
                }
            });
        """ % json.dumps(self.base_url + '/Other'))
        super().launch_browser(log, '--load-extension', directory, *urls)


def check(session):
    notes = next(t for t in session.snap()['tabs'] if t['active'])

    def js(code):
        return session.conn.evaluate(notes['context'], code)

    wait_for(lambda: js('document.body.dataset.ready === "yes"'), 6)

    def call(action):
        print('extension', action)
        js(f'(delete document.body.dataset.result, postMessage({{runeTest: "{action}"}}, "*"), true)')
        message = json.loads(wait_for(lambda: js('document.body.dataset.result || ""'), 6))
        assert 'result' in message, message
        return message['result']

    def extensions():
        return session.snap().get('extensions', {})

    def shown(kind):
        return wait_for(lambda: extensions().get(kind), 4)

    def hidden(kind):
        wait_for(lambda: kind not in extensions(), 4)

    def shortcut(key):
        session.keys('-M', 'alt', '-M', 'shift', '-k', key, '-m', 'shift', '-m', 'alt')

    def check_panel(kind, panel):
        assert panel['name'] == 'Rune window fixture', panel
        x, y = panel['x'] + 100, panel['y'] + 128

        def check_color(stage, color):
            shot = Image.open(session.shot(kind + '-' + stage)).convert('RGB')
            assert shot.getpixel((x, y)) == color, (kind, stage, shot.getpixel((x, y)))

        check_color('opened', (18, 52, 86))
        time.sleep(0.25)
        session.click_xy(x, y)
        check_color('clicked', (18, 120, 86))
        session.keys('-k', 'k')
        check_color('typed', (155, 24, 118))
        assert not js('document.body.dataset.leaked'), 'panel input reached the tab'
        session.click_xy(panel['x'] + panel['width'] - 22, panel['y'] + 18)
        hidden(kind)

    assert extensions()['loaded'] and len(extensions()['actions']) == 2
    print('Extension checks in', session.out)
    session.shot('initial')
    js("""(()=>{
        document.addEventListener('click', () => document.body.dataset.leaked = 'click');
        document.addEventListener('keydown', e => { if(e.key==='k') document.body.dataset.leaked = 'key'; });
        return true;
    })()""")
    shortcut('p')
    check_panel('popup', shown('popup'))
    full_width = js('innerWidth')
    shortcut('s')
    side = shown('sidebar')
    wait_for(lambda: js('innerWidth') == full_width - side['width'], 3)
    check_panel('sidebar', side)
    wait_for(lambda: js('innerWidth') == full_width, 3)
    session.click_xy(1162, 56)
    menu = shown('menu')
    session.shot('menu')
    pin = (menu['x'] + menu['width'] - 26, menu['y'] + 28)
    for pinned in (False, True):
        session.click_xy(*pin)
        wait_for(lambda: extensions()['actions'][0]['pinned'] == pinned, 4)
    session.click_xy(menu['x'] + 90, menu['y'] + 28)
    hidden('menu')
    shown('popup')
    session.keys('-k', 'Escape')
    hidden('popup')
    session.click_xy(1130, 58)
    shown('popup')
    session.click_xy(700, 400)
    hidden('popup')
    assert not js('document.body.dataset.leaked'), 'outside click reached page'
    session.click_xy(1162, 56)
    menu = shown('menu')
    session.click_xy(menu['x'] + 90, menu['y'] + 68)
    side = shown('sidebar')
    hidden('menu')
    session.click_xy(side['x'] + side['width'] - 22, side['y'] + 18)
    hidden('sidebar')
    print('Extension toolbar, menus, pinning, sidebar and popup input passed')

    session.cmd(type='tab.create', url=session.base_url + '/Docs', private=False)
    docs = wait_for(lambda: next((t for t in session.snap()['tabs'] if t['title'] == 'Docs'), None))
    windows = call('list')
    assert len(windows) == 1 and len(windows[0]['tabs']) == 2, windows
    assert call('activate')['active']
    assert session.snap()['activeTabId'] == notes['id']
    assert call('pin')['pinned']
    assert session.snap()['tabs'][0]['id'] == docs['id']
    assert not call('unpin')['pinned']
    call('move')
    assert session.snap()['tabs'][0]['id'] == notes['id']
    session.cmd(type='tab.close', tabId=docs['id'])
    wait_for(lambda: len(session.snap()['tabs']) == 1)
    assert call('closed')[0]['tab']['url'].endswith('/Docs')
    call('restore')
    wait_for(lambda: any(t['title'] == 'Docs' for t in session.snap()['tabs']))
    call('new')
    wait_for(lambda: len(session.windows()) == 2)
    assert len(call('list')) == 2
    assert call('remove')
    wait_for(lambda: len(session.windows()) == 1)
    print('Rune WebExtension window, tab and session checks passed')


if __name__ == '__main__':
    browser = golden['test_browser'](__doc__)
    out = ROOT / 'artifacts' / ('rune-extensions-' + time.strftime('%Y%m%d-%H%M%S'))
    server = golden['GoldenFixtureServer']()
    try:
        with ExtensionSession(out, browser, server.start(), 'rune') as session:
            check(session)
    finally:
        server.stop()
