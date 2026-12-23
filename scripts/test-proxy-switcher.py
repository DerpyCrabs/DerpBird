#!/usr/bin/env python3
"""Verify proxy IPC, persistence and real HTTP/subresource/WebSocket routing in an isolated Rune window."""
import argparse, base64, hashlib, json, runpy, socket, tempfile, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from build_config import engine_build
from desktop_perf_harness import wait_for, stop_process
from threading import Thread

root = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--output', type=Path)
args = parser.parse_args()
output = args.output or Path(tempfile.mkdtemp(prefix='proxy-network-', dir=root/'artifacts'))
output.mkdir(parents=True, exist_ok=True)
profile = output/'profile'
assert not profile.exists(), 'Use a fresh test output directory'
(profile/'config').mkdir(parents=True)
(profile/'data').mkdir()
(profile/'config/Settings.json').write_text(json.dumps({'firstRunComplete': True, 'restorePreviousSession': False, 'backgroundNetworking': {'enabled': False}, 'contentBlockers': {'enabled': False}}))
(profile/'data/ImportWelcomeSeen').write_text('1')
proxy_requests, origin_requests = [], []
class Origin(BaseHTTPRequestHandler):
    def do_GET(self):
        origin_requests.append(self.path)
        body=b'<!doctype html><title>DIRECT fixture</title><h1>Direct</h1>'
        if self.path.startswith('/failures'):
            body=f'<!doctype html><title>Waiting</title><script>fetch("http://127.0.0.2:{origin.server_port}/failure").then(()=>document.title="Failure recorded").catch(()=>document.title="Failure recorded");</script>'.encode()
        self.send_response(200);self.send_header('Content-Type','text/html');self.send_header('Content-Length',str(len(body)));self.send_header('Cache-Control','no-store');self.end_headers();self.wfile.write(body)
    def log_message(self,*_): pass
class Proxy(BaseHTTPRequestHandler):
    def do_CONNECT(self):
        proxy_requests.append('CONNECT '+self.path)
        self.send_response(200);self.end_headers();self.close_connection=False
    def do_GET(self):
        proxy_requests.append(self.path)
        if self.headers.get('Upgrade','').lower()=='websocket':
            key=self.headers['Sec-WebSocket-Key']
            accept=base64.b64encode(hashlib.sha1((key+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').encode()).digest()).decode()
            self.send_response(101);self.send_header('Upgrade','websocket');self.send_header('Connection','Upgrade');self.send_header('Sec-WebSocket-Accept',accept);self.end_headers();return
        if '/asset.js' in self.path:
            body=b'document.title="PROXIED fixture";new WebSocket("ws://socket.proxy-fixture.invalid/socket");';kind='application/javascript'
        else:
            body=b'<!doctype html><title>PROXIED fixture</title><h1>Proxy</h1><script src="http://asset.proxy-fixture.invalid/asset.js"></script>';kind='text/html'
        self.send_response(200);self.send_header('Content-Type',kind);self.send_header('Content-Length',str(len(body)));self.send_header('Cache-Control','no-store');self.end_headers();self.wfile.write(body)
    def log_message(self,*_): pass
origin=ThreadingHTTPServer(('127.0.0.1',0),Origin);proxy=ThreadingHTTPServer(('127.0.0.1',0),Proxy)
for server in [origin,proxy]:Thread(target=server.serve_forever,daemon=True).start()
golden = runpy.run_path(str(root/'scripts/capture-rune-golden.py'))


class ProxySession(golden['GoldenSession']):
    def launch_browser(self, log, *urls):
        self.profile = profile.resolve()
        for key in list(self.env):
            if key.lower() == 'no_proxy':
                del self.env[key]
        super().launch_browser(log, 'about:blank')


session = ProxySession(output, engine_build()/'bin/ladybird', 'about:blank', 'rune')
request = session.rpc


def rejected(payload):
    try:
        request(payload)
    except RuntimeError as error:
        return isinstance(error.args[0], dict) and error.args[0].get('type') == 'error'
    return False


def active():
    state = session.snap()
    return next(t for t in state['tabs'] if t['id'] == state['activeTabId'])


def navigate(url):
    session.cmd(type='tab.navigate', tabId=active()['id'], url=url)
    wait_for(lambda: active()['url'] == url, 15)


def title(text):
    wait_for(lambda: active()['title'] == text, 15)


results={}
try:
    session.__enter__()
    snapshot=request({'type':'proxy.get'})
    options={'schemaVersion':2,'+proxy':{'name':'proxy','profileType':'FixedProfile','fallbackProxy':{'scheme':'http','host':'127.0.0.1','port':proxy.server_port}},'+auto':{'name':'auto','profileType':'SwitchProfile','defaultProfileName':'direct','rules':[{'condition':{'conditionType':'HostWildcardCondition','pattern':'*.proxy-fixture.invalid'},'profileName':'proxy'}]}}
    snapshot=request({'type':'proxy.replace','revision':snapshot['revision'],'options':options,'active':'auto'})
    navigate('http://page.proxy-fixture.invalid/page');title('PROXIED fixture')
    deadline=time.monotonic()+5
    while not any('/socket' in url for url in proxy_requests) and time.monotonic()<deadline:time.sleep(.05)
    assert any('/asset.js' in url for url in proxy_requests),proxy_requests
    assert any('/socket' in url for url in proxy_requests),proxy_requests
    results['http_subresources_websocket_remote_dns']=True
    navigate(f'http://127.0.0.1:{origin.server_port}/direct');title('DIRECT fixture');assert '/direct' in origin_requests
    results['automatic_direct_fallback']=True
    old=dict(snapshot)
    snapshot=request({'type':'proxy.replace',**snapshot,'active':'proxy'})
    navigate(f'http://127.0.0.1:{origin.server_port}/forced');title('PROXIED fixture');assert '/forced' not in origin_requests
    results['live_switch_existing_request_server']=True
    assert rejected({'type':'proxy.replace',**old,'active':'direct'})
    results['stale_window_rejected']=True
    invalid=json.loads(json.dumps(snapshot));invalid['options']['+auto']['defaultProfileName']='auto'
    assert rejected({'type':'proxy.replace',**invalid})
    assert request({'type':'proxy.get'})==snapshot
    results['invalid_import_is_atomic']=True
    snapshot=request({'type':'proxy.replace',**snapshot,'active':'direct'})
    navigate(f'http://127.0.0.1:{origin.server_port}/after-switch');title('DIRECT fixture');assert '/after-switch' in origin_requests
    results['direct_mode_after_proxy']=True
    failure_url=f'http://127.0.0.1:{origin.server_port}/failures'
    navigate(failure_url);title('Failure recorded')
    site=request({'type':'proxy.site','url':failure_url})
    assert site['profile']=='direct' and not site['proxied'],site
    assert any(f['host']=='127.0.0.2' and f['count']>=1 for f in site['failures']),site
    assert rejected({'type':'proxy.site','url':'https://stale.invalid/'})
    changed=json.loads(json.dumps(snapshot));changed['options']['-derpbirdDomainRules']={'127.0.0.2':'proxy'}
    assert rejected({'type':'proxy.replace',**changed,'currentURL':'https://stale.invalid/'})
    snapshot=request({'type':'proxy.replace',**changed,'currentURL':failure_url})
    site=request({'type':'proxy.site','url':failure_url})
    assert site['failures'][0]['proxied'] and site['failures'][0]['count']>=1,site
    # The previous document already has the expected title.
    navigate(failure_url)
    wait_for(lambda: any('127.0.0.2:' in url and '/failure' in url for url in proxy_requests), 15)
    title('Failure recorded')
    site=request({'type':'proxy.site','url':failure_url})
    assert site['failures']==[],site
    assert any('127.0.0.2:' in url and '/failure' in url for url in proxy_requests),proxy_requests
    assert not site['proxied'],site
    results['failed_requests_without_devtools_and_proxy_retry']=True
    changed=json.loads(json.dumps(snapshot));changed['options']['-derpbirdDomainRules']['127.0.0.1']='proxy'
    snapshot=request({'type':'proxy.replace',**changed,'currentURL':failure_url})
    assert request({'type':'proxy.site','url':failure_url})['profile']=='proxy'
    navigate(f'http://127.0.0.1:{origin.server_port}/domain-on');title('PROXIED fixture')
    assert '/domain-on' not in origin_requests
    changed=json.loads(json.dumps(snapshot));del changed['options']['-derpbirdDomainRules']['127.0.0.1']
    snapshot=request({'type':'proxy.replace',**changed})
    navigate(f'http://127.0.0.1:{origin.server_port}/domain-off');title('DIRECT fixture')
    assert '/domain-off' in origin_requests
    results['domain_toggle_preserves_global_default']=snapshot['active']=='direct'
    snapshot=request({'type':'proxy.replace',**snapshot,'active':'auto'})
    session.conn.close()
    stop_process(session.browser)
    session.launch_browser('restarted.log')
    assert request({'type':'proxy.get'})==snapshot
    navigate('http://page.proxy-fixture.invalid/restarted');title('PROXIED fixture')
    results['restart_persistence_before_first_request']=True
    assert (profile/'config/DerpBirdProxy.json').stat().st_mode & 0o777 == 0o600
    results['owner_only_settings']=True
    with socket.socket() as unavailable:
        unavailable.bind(('127.0.0.1',0))
        broken=json.loads(json.dumps(snapshot));broken['options']['+proxy']['fallbackProxy']['port']=unavailable.getsockname()[1]
        broken=request({'type':'proxy.replace',**broken,'active':'proxy'})
        navigate(f'http://127.0.0.1:{origin.server_port}/must-not-connect-directly')
        wait_for(lambda: not active()["loading"], 15)
        assert '/must-not-connect-directly' not in origin_requests
        assert request({'type':'proxy.get'})['active']=='proxy'
    results['failed_proxy_does_not_fall_back_to_direct']=True
    (output/'results.json').write_text(json.dumps(results,indent=2)+'\n')
    print(json.dumps(results));print('Artifacts:',output)
finally:
    session.__exit__(None, None, None)
    for server in [origin,proxy]:server.shutdown();server.server_close()
