#!/usr/bin/env python3
"""Run: python3 tests/frontend_browser.py (requires Playwright and Chromium)."""
import functools
import json
from pathlib import Path
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from playwright.sync_api import sync_playwright

WEB = Path(__file__).resolve().parents[1] / 'app/src/main/assets/web'


class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass


MOCK = r"""
window.mock = {
  user: 'AAA-111-AAA', calls: [], pending: [], notices: [], analyticsError: false,
  state: {run:false,starting:false,closing:false,conn:true,tf:'M5',sym:'XAUUSD',
    ea:{name:'GoldGridscalpingMT5',mode:'goldgrid'}, info:{login:'111',server:'Demo',hasPw:true},
    pos:[],wins:1,losses:1,breakeven:1,bal:10000,eq:10000},
  analytics: {ok:true,totals:{trades:3,wins:1,losses:1,breakeven:1,winRate:33.33,netPnl:-2.5,opens:4},
    series:[{day:'2026-12-01',trades:2,wins:1,losses:1,breakeven:0,winRate:50,cumulativeWinRate:50,netPnl:-3.5},
            {day:'2026-12-02',trades:1,wins:0,losses:0,breakeven:1,winRate:0,cumulativeWinRate:33.33,netPnl:1}],
    scope:'GoldGrid positions; net of fees. UTC days.'},
  reply(data, http=200) {
    const request = this.pending.shift();
    if(!request) throw Error('No pending action');
    if(data.ok) for(const k of ['run','starting','closing']) if(typeof data[k]==='boolean') this.state[k]=data[k];
    window.__vpsCb(request.id,http,JSON.stringify(data));
  }
};
window.Android = {
 token:()=> 'token', vpsInfo:()=> JSON.stringify({url:'http://16.171.148.30:8766',hasKey:!!mock.user,user:mock.user}),
 saveVps(){}, saveCode(_t,code){mock.user=code;return true;},clearUser(){mock.user='';},
 notifications(...args){mock.notices.push(args);},
 vps(_t,id,method,path,body){
   const request={id,method,path,body:body?JSON.parse(body):null}; mock.calls.push(request);
   if(method==='POST' && ['/api/run','/api/kill'].includes(path)){mock.pending.push(request);return;}
   let data=path==='/api/status'?mock.state:path==='/api/feed'?[]:path==='/api/analytics'?
     (mock.analyticsError?{ok:false,error:'History unavailable'}:mock.analytics):{ok:true};
   const text=JSON.stringify(data);setTimeout(()=>window.__vpsCb(id,200,text),0);
 }
};
"""


def refresh(page):
    page.evaluate("document.getElementById('signin')?.remove()")
    page.evaluate("async()=>{await B.pollNow(); const {mountLive}=await import('./js/lux/live.js'); window.__go('live');}")


def action(page, data):
    page.evaluate('data=>mock.reply(data)', data)
    page.evaluate("document.getElementById('signin')?.remove()")
    page.wait_for_function("document.querySelector('.crown').getAttribute('aria-disabled')==='false' || !mock.state.info.hasPw || mock.state.closing")


def main():
    server = ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(QuietHandler, directory=str(WEB)))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    checks = 0
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(executable_path='/usr/bin/chromium', args=['--no-sandbox'])
            page = browser.new_page(viewport={'width': 390, 'height': 844}, reduced_motion='reduce')
            errors = []
            page.on('pageerror', lambda error: errors.append(str(error)))
            page.add_init_script(MOCK)
            page.goto(f'http://127.0.0.1:{server.server_port}/')
            page.wait_for_function('window.__luxOk === true')
            page.evaluate("async()=>{window.B=(await import('./js/lux/native.js')).B;await B.pollNow();window.__go('live');}")
            crown = page.locator('.crown')
            page.wait_for_function("document.querySelector('.crown').getAttribute('aria-disabled')==='false'")
            assert page.locator('.trio > div:nth-child(2)').get_by_role('button', name='Analytics').count() == 1
            assert page.locator('.trio > div:nth-child(2) b').inner_text() == '33%'
            checks += 1

            # Broker credentials trigger an idle MT5 login; Start must wait for verified readiness.
            page.evaluate('mock.state.conn=false;mock.state.idleStarting=true')
            page.wait_for_timeout(80)
            refresh(page)
            assert crown.get_attribute('aria-disabled') == 'true'
            assert 'Signing in to MT5' in page.locator('.hint').inner_text()
            page.evaluate('mock.state.conn=true;mock.state.idleStarting=false')
            refresh(page)
            assert crown.get_attribute('aria-disabled') == 'false'
            checks += 1

            # A short press must retain the existing hold-to-start safety mechanic.
            crown.dispatch_event('pointerdown'); page.wait_for_timeout(120); crown.dispatch_event('pointerup')
            assert page.evaluate('mock.pending.length') == 0
            crown.dispatch_event('pointerdown')
            page.wait_for_function('mock.pending.length===1')
            assert crown.get_attribute('aria-disabled') == 'true'
            assert crown.locator('b').inner_text() == 'Wait'
            assert page.locator('#toast').inner_text() != 'Started'
            crown.dispatch_event('pointerdown'); crown.dispatch_event('keydown', {'key': 'Enter'})
            assert page.evaluate('mock.pending.length') == 1
            action(page, {'ok': True, 'run': False, 'starting': True})
            assert crown.locator('b').inner_text() == 'Starting'
            assert 'Starting GoldGridscalpingMT5' in page.locator('.hint').inner_text()
            assert 'M5' in page.locator('.hint').inner_text()
            checks += 1

            # Stop/cancel remains enabled while server-side MT5 startup is pending.
            crown.dispatch_event('pointerdown')
            assert page.evaluate('mock.pending[0].body.on') is False
            action(page, {'ok': False, 'error': 'Terminal termination failed'})
            assert page.locator('#toast').inner_text() == 'Terminal termination failed'
            assert page.evaluate('B.status().starting') is True
            crown.dispatch_event('pointerdown')
            action(page, {'ok': True, 'run': False, 'starting': False})
            checks += 1

            # An accepted start can fail later while MT5 verifies the account; show that async error inline, never as a pop-up.
            page.wait_for_timeout(80)
            crown.dispatch_event('pointerdown')
            page.wait_for_function('mock.pending.length===1')
            action(page, {'ok': True, 'run': False, 'starting': True})
            page.wait_for_timeout(80)
            page.evaluate("mock.state.starting=false;mock.state.run=false;mock.state.err='Could not verify your broker account'")
            refresh(page)
            assert page.locator('#toast').inner_text() != 'Could not verify your broker account'
            assert 'Could not verify your broker account' in page.locator('.hint').inner_text()
            checks += 1
            page.evaluate("mock.state.err=''"); refresh(page)

            # The server retries temporary sign-in problems by itself: show its real step and a countdown, never a failure.
            page.evaluate("mock.state.conn=false;mock.state.idleStarting=true;mock.state.phase='Broker accepted the login. Reading your account…'"); refresh(page)
            assert 'Reading your account' in page.locator('.hint').inner_text()
            page.evaluate("mock.state.idleStarting=false;mock.state.phase='';mock.state.retrying=true;mock.state.retryIn=12;mock.state.err='MT5 could not reach your broker yet. The server keeps trying by itself.'"); refresh(page)
            assert 'keeps trying by itself' in page.locator('.hint').inner_text()
            assert 'Next try in 12 s' in page.locator('.hint').inner_text()
            assert page.locator('#connTxt').inner_text() == 'Reconnecting'
            assert crown.get_attribute('aria-disabled') == 'true'
            checks += 1

            # The black sign-in box stays calm while the server retries, and only a refusal by the broker ends it as failed.
            page.evaluate("async()=>{await B.pollNow();const m=await import('./js/lux/signin.js');window.__box=m.openSignIn();window.__box.settle('pending');}")
            page.wait_for_function("document.querySelector('#signin [role=status]').textContent.includes('Next try in 12 s')", timeout=8000)
            assert 'FAILED' not in page.locator('#signin [role=status]').inner_text()
            page.evaluate("mock.state.retrying=false;mock.state.rejected=true;mock.state.err='Your broker did not accept the sign-in. Check the login number, password and exact server name, then tap Save.'")
            page.evaluate("B.pollNow()")
            page.wait_for_function("document.querySelector('#signin [role=status]').textContent.includes('FAILED')", timeout=8000)
            assert 'did not accept' in page.locator('#signin [role=status]').inner_text()
            page.evaluate("document.getElementById('signin')?.remove()")
            page.evaluate("mock.state.rejected=false;mock.state.retrying=false;mock.state.conn=true;mock.state.err=''"); refresh(page)
            assert crown.get_attribute('aria-disabled') == 'false'
            checks += 1

            page.evaluate("mock.state.run=true;mock.state.err=''"); refresh(page)
            assert 'GoldGridscalpingMT5' in page.locator('.hint').inner_text()
            assert 'M5' in page.locator('.hint').inner_text()
            assert 'every tick' not in page.locator('.hint').inner_text()
            page.get_by_role('button', name='Close all and stop', exact=True).click()
            page.wait_for_function("document.querySelector('#sheet').textContent.includes('pending orders are cancelled')")
            page.locator('#sheet').get_by_role('button', name='Close all', exact=True).click()
            page.wait_for_function('mock.pending.length===1')
            assert page.get_by_role('button', name='Pending…', exact=True).is_disabled()
            page.evaluate("mock.reply({ok:true,run:false,starting:false,closing:true})")
            page.wait_for_function("document.querySelector('.hint').textContent.includes('Closing trades')")
            assert crown.get_attribute('aria-disabled') == 'true'
            assert page.get_by_role('button', name='Closing trades…', exact=True).is_disabled()
            crown.dispatch_event('pointerdown')
            assert page.evaluate('mock.pending.length') == 0
            page.evaluate("mock.state.closing=false;mock.state.err='Close all: Broker rejected closure'"); refresh(page)
            assert 'Broker rejected closure' in page.locator('.hint').inner_text()
            checks += 1

            page.evaluate('mock.analyticsError=true')
            page.get_by_role('button', name='Analytics', exact=True).click()
            page.wait_for_function("document.querySelector('#an').textContent.includes('History unavailable')")
            assert page.locator('#an').get_by_role('button', name='Retry').count() == 1
            page.evaluate('mock.analyticsError=false')
            page.locator('#an').get_by_role('button', name='Retry').click()
            page.wait_for_function("document.querySelector('#an .hero')")
            page.wait_for_function("document.querySelector('#an .hero').textContent==='\u22122.50'")
            assert 'Profit factor' in page.locator('#an').text_content()
            assert page.locator('#an svg.ch').count() == 4
            assert page.evaluate("mock.calls.some(c=>c.path.startsWith('/api/events'))") is False
            page.locator('#an').get_by_role('button', name='7D').click()
            page.locator('#an .back').click()
            page.wait_for_function("!document.querySelector('#an')")
            checks += 1

            # Both existing themes and compact phones must keep controls and sheet inside the viewport.
            for width in [320, 390, 520]:
                page.set_viewport_size({'width': width, 'height': 740})
                for theme in ['dark', 'light']:
                    page.evaluate('theme=>document.documentElement.dataset.theme=theme', theme)
                    assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
                    page.get_by_role('button', name='Analytics', exact=True).click()
                    page.wait_for_function("document.querySelector('#an .hero')")
                    assert page.evaluate('document.querySelector("#an").scrollWidth<=innerWidth')
                    page.locator('#an .back').click()
                    page.wait_for_function("!document.querySelector('#an')")
                    checks += 1

            # No private sheet data remains visible when disconnecting or switching accounts.
            page.evaluate('B.signOut()')
            assert page.locator('#sheet').inner_text().find('GoldGrid positions') == -1
            assert page.locator('#sheet').get_attribute('class').find('on') == -1
            assert page.evaluate('B.user()') == ''
            assert page.locator('.trio > div:nth-child(2) b').inner_text() == '–'
            checks += 1

            # Empty history is empty, not a fabricated chart; one real day still draws.
            page.evaluate("async()=>{await B.connect('BBB-222-BBB');mock.analytics.series=[];mock.analytics.totals.trades=0;window.__go('live');}")
            page.get_by_role('button', name='Analytics', exact=True).click()
            page.wait_for_function("document.querySelector('#an').textContent.includes('No closed trades yet')")
            assert page.locator('#an svg.ch').count() == 0
            page.locator('#an .back').click(); page.wait_for_function("!document.querySelector('#an')")
            page.evaluate("mock.analytics.series=[{day:'2026-12-03',trades:1,wins:0,losses:0,breakeven:1,winRate:0,cumulativeWinRate:0,netPnl:0}];mock.analytics.totals.trades=1")
            page.get_by_role('button', name='Analytics', exact=True).click()
            page.wait_for_function("document.querySelectorAll('#an svg.ch').length===4")
            assert page.locator('#an svg.ch').first.locator('desc').text_content().find('2026-12-03') >= 0
            page.locator('#an .back').click(); page.wait_for_function("!document.querySelector('#an')")
            checks += 1
            assert not errors, errors
            browser.close()
        print(f'PASS: {checks} browser integration checks (Chromium, mocked signed Android API).')
    finally:
        server.shutdown()
        server.server_close()


if __name__ == '__main__':
    main()
