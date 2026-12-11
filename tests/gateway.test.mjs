// Uses fake terminal files and synthetic broker records. NEVER connects to MetaTrader or a broker.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const delay = ms => new Promise(r => setTimeout(r, ms));
const freePort = () => new Promise(resolve => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
const sha = s => crypto.createHash('sha256').update(s).digest('hex');

test('gateway provisions ten isolated GoldGrid M5 accounts and never falls back to old engine', { timeout: 120000 }, async () => {
  if (process.platform === 'win32') return; // This harness intentionally exercises the no-Windows execution guard.
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'goldgrid-gateway-'));
  const publicPort = await freePort(), adminPort = await freePort();
  // Reserve a contiguous worker range without using live/default application ports.
  let base = 20000 + Math.floor(Math.random() * 10000);
  const source = path.join(home, 'source'); fs.mkdirSync(source); fs.writeFileSync(path.join(source, 'terminal64.exe'), 'FAKE TEST FIXTURE - NOT EXECUTABLE');
  fs.writeFileSync(path.join(home, 'gateway.json'), JSON.stringify({ appKey: 'fixture', eaToken: 'fixture', appPort: publicPort, adminPort, maxUsers: 10, workerBase: base, mt5Source: source, allowLive: false }));
  fs.writeFileSync(path.join(home, 'users.json'), JSON.stringify({ owner: { n: 1, code: 'k7m-4qx-9td', workerKey: 'owner-worker-key', created: Date.now() } }));
  const child = spawn(process.execPath, [path.join(ROOT, 'vps', 'gateway.js')], { env: { ...process.env, KANAIRY_HOME: home, KANAIRY_MT5_SOURCE: source }, stdio: ['ignore', 'pipe', 'pipe'] });
  let logs = ''; child.stdout.on('data', d => logs += d); child.stderr.on('data', d => logs += d);
  const url = `http://127.0.0.1:${publicPort}`;
  const admin = route => fetch(`http://127.0.0.1:${adminPort}${route}`, { headers: { 'X-Admin-Key': 'fixture' } }).then(r => r.json());
  const signed = async (code, method, route, payload) => {
    const c = code.toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/O/g, '0').replace(/I/g, '1'), key = sha('kanairy-key:' + c), id = sha('kanairy-id:' + c).slice(0, 16);
    const body = payload === undefined ? '' : JSON.stringify(payload), ts = String(Date.now()), nonce = crypto.randomBytes(6).toString('hex');
    const sig = crypto.createHmac('sha256', key).update(`${ts}\n${nonce}\n${method}\n${route}\n${body}`).digest('hex');
    const headers = { 'X-Ts': ts, 'X-Nonce': nonce, 'X-Sig': sig, 'X-Id': id, 'Content-Type': 'application/json' };
    const response = await fetch(url + route, { method, headers, ...(body ? { body } : {}) });
    return { status: response.status, data: await response.json(), headers };
  };
  try {
    for (let n = 0; n < 400; n++) { try { if ((await fetch(url + '/api/status')).status === 401) break; } catch { /* starting */ } await delay(50); }
    assert.equal((await fetch(`http://127.0.0.1:${adminPort}/list`)).status, 401);
    const owner = (await admin('/list')).users.find(u => u.name === 'owner'); assert.deepEqual(owner, { name: 'owner', code: 'K7M-4QX-9TD' }, logs);
    for (let n = 2; n <= 10; n++) assert.equal((await admin('/new?name=user' + n)).ok, true);
    assert.equal((await admin('/new?name=eleven')).ok, false);
    const users = (await admin('/list')).users; assert.equal(users.length, 10);
    let status;
    for (let n = 0; n < 400; n++) { status = await signed(owner.code, 'GET', '/api/status'); if (status.status === 200 && status.data.prep === 'ready') break; await delay(50); }
    assert.equal(status.status, 200, logs); assert.equal(status.data.tf, 'M5'); assert.equal(status.data.run, false); assert.equal(status.data.ea.name, 'GoldGridscalpingMT5');
    const me = await signed(owner.code, 'GET', '/api/me'); assert.equal(me.data.timeframe, 'M5');
    const replay = await fetch(url + '/api/me', { headers: me.headers }); assert.equal(replay.status, 401);
    assert.equal((await signed(owner.code, 'GET', '/api/account/delete')).status, 404);
    const noCredentials = await signed(owner.code, 'POST', '/api/run', { on: true }); assert.equal(noCredentials.data.ok, false);
    const login = await signed(owner.code, 'POST', '/api/login', { login: '1234', server: 'Demo', password: 'test-password', symbol: 'XAUUSD', tf: 'M1' });
    assert.equal(login.data.ok, true); assert.equal(login.data.tf, 'M5'); assert.equal(login.data.verified, false); assert.equal(login.data.conn, false);
    const injection = await signed(owner.code, 'POST', '/api/login', { login: '1234', server: 'Demo\n[Experts]', password: 'pw', symbol: 'XAUUSD' }); assert.equal(injection.data.ok, false);
    const second = users.find(u => u.name === 'user2');
    let other;
    for (let n = 0; n < 400; n++) { other = await signed(second.code, 'GET', '/api/status'); if (other.status === 200) break; await delay(50); }
    assert.equal(other.data.info.login, '');
    for (const u of users) {
      const dir = path.join(home, 'mt5', u.name);
      for (let n = 0; n < 600 && !fs.existsSync(path.join(dir, 'MQL5', 'Experts', 'GoldGridscalpingMT5.ex5')); n++) await delay(25);
      assert.ok(fs.existsSync(path.join(dir, 'MQL5', 'Experts', 'GoldGridscalpingMT5.ex5')), u.name);
      const config = fs.readFileSync(path.join(dir, 'config', 'common.ini'), 'utf8');
      assert.match(config, /https:\/\/127\.0\.1\.10/); assert.match(config, /Enabled=0/);
    }
    const folder = path.join(home, 'users', 'owner', 'data'), state = JSON.parse(fs.readFileSync(path.join(folder, 'state.json')));
    fs.writeFileSync(path.join(folder, 'monitor.json'), JSON.stringify({ up: true, at: Date.now() / 1000, login: '1234', server: 'Demo', symbol: 'XAUUSD', tradeMode: 0, accountTradeAllowed: true, pos: [] }));
    await signed(owner.code, 'GET', '/api/status'); // initialize notification baseline with no history
    const time = Math.max(Date.now(), state.trackingFrom + 1);
    const deal = { login: '1234', server: 'Demo', symbol: 'XAUUSD', expert: true, ticket: '1', pos: 'test1', time, entry: 0, type: 0, volume: 0.1, price: 2000, profit: 0, commission: -1, swap: 0, fee: 0 };
    fs.writeFileSync(path.join(folder, 'goldgrid-deals.jsonl'), JSON.stringify(deal) + '\n');
    const events = await signed(owner.code, 'GET', '/api/events?after=0');
    assert.equal(events.data.events.length, 1); assert.equal(events.data.events[0].k, 'open');
    assert.equal((await signed(owner.code, 'GET', '/api/events?after=' + events.data.cursor)).data.events.length, 0);
    const latest = await signed(owner.code, 'GET', '/api/events?after=latest'); assert.equal(latest.data.events.length, 0);
    assert.equal((await signed(second.code, 'GET', '/api/events?after=0')).data.events.length, 0);
    fs.appendFileSync(path.join(folder, 'goldgrid-deals.jsonl'), JSON.stringify({ ...deal, ticket: '2', entry: 1, type: 1, profit: 10, time: time + 1 }) + '\n');
    const analysis = await signed(owner.code, 'GET', '/api/analytics'); assert.equal(analysis.data.totals.trades, 1); assert.equal(analysis.data.totals.netPnl, 8);
    const legacy = await signed(owner.code, 'POST', '/api/ea/mode', { mode: 'kanairy', tf: 'M1' }); assert.equal(legacy.status, 410);
    const start = await signed(owner.code, 'POST', '/api/run', { on: true }); assert.equal(start.data.starting, true);
    // The start runs asynchronously; a loaded CI machine can need much longer than 100 ms to report the error.
    let failed;
    for (let n = 0; n < 200; n++) { failed = await signed(owner.code, 'GET', '/api/status'); if (/Windows VPS/.test(failed.data.err || '')) break; await delay(50); }
    assert.equal(failed.data.run, false); assert.match(failed.data.err, /Windows VPS/);
    assert.equal((await signed(owner.code, 'POST', '/api/run', { on: false })).data.run, false);
    const secrets = fs.readFileSync(path.join(folder, 'secrets.json'), 'utf8'); assert.ok(!secrets.includes('test-password'));
  } finally {
    child.kill('SIGTERM'); await Promise.race([new Promise(r => child.once('exit', r)), delay(8000)]);
    fs.rmSync(home, { recursive: true, force: true });
  }
});
