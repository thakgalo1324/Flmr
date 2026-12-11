// End-to-end test of the server's self-healing sign-in. It runs the REAL vps/server.js in its Windows code path
// (KANAIRY_SIM=1) against a fake MT5 terminal and a fake data reader (tests/fixtures). It never touches MetaTrader
// or a broker. Each test says what goes wrong with the "broker" and checks that the server copes WITHOUT the person
// logging in again.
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
const SKIP = process.platform === 'win32' ? 'The fake terminal programs are shell scripts' : false;

async function until(check, ms, what) {
  const end = Date.now() + ms; let last;
  while (Date.now() < end) { last = await check(); if (last) return last; await delay(60); }
  assert.fail(`Timed out waiting for: ${typeof what === 'function' ? what() : what}`);
}

async function boot(launches, env = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kanairy-sim-'));
  const port = await freePort(), appKey = crypto.randomBytes(16).toString('hex');
  const dataDir = path.join(home, 'mt5', 'sim'), ctl = path.join(home, 'sim');
  fs.mkdirSync(dataDir, { recursive: true }); fs.mkdirSync(ctl, { recursive: true }); fs.mkdirSync(path.join(home, 'data'), { recursive: true });
  const terminal = path.join(dataDir, 'terminal64.exe'), reader = path.join(ctl, 'fakepy');
  fs.copyFileSync(path.join(ROOT, 'tests/fixtures/sim-terminal.cjs'), terminal); fs.chmodSync(terminal, 0o755);
  fs.copyFileSync(path.join(ROOT, 'tests/fixtures/sim-reader.cjs'), reader); fs.chmodSync(reader, 0o755);
  fs.writeFileSync(path.join(ctl, 'scenario.json'), JSON.stringify({ launches }));
  fs.writeFileSync(path.join(home, 'data', 'warm.json'), '{}'); // skip the one-time warm-up start
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ appKey, appPort: port, appHost: '127.0.0.1', portable: true, allowLive: true, mt5Path: terminal, mt5DataDir: dataDir, pythonPath: reader }));
  const child = spawn(process.execPath, [path.join(ROOT, 'vps/server.js')], {
    env: { ...process.env, KANAIRY_SIM: '1', KANAIRY_HOME: home, KANAIRY_VERIFY_MS: '2500', KANAIRY_VERIFY_ATTEMPTS: '2', KANAIRY_BRIDGE_GRACE_MS: '700',
      KANAIRY_PAUSE_MS: '150', KANAIRY_RETRY_BASE_MS: '1200', KANAIRY_TICK_MS: '250', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let logs = ''; child.stdout.on('data', d => logs += d); child.stderr.on('data', d => logs += d);
  const call = async (method, route, payload) => {
    const body = payload === undefined ? '' : JSON.stringify(payload), ts = String(Date.now()), nonce = crypto.randomBytes(8).toString('hex');
    const sig = crypto.createHmac('sha256', appKey).update(`${ts}\n${nonce}\n${method}\n${route}\n${body}`).digest('hex');
    const response = await fetch(`http://127.0.0.1:${port}${route}`, { method, headers: { 'X-Ts': ts, 'X-Nonce': nonce, 'X-Sig': sig, 'Content-Type': 'application/json' }, ...(body ? { body } : {}) });
    return response.json();
  };
  const api = {
    home, ctl, logs: () => logs, call,
    status: () => call('GET', '/api/status'),
    launches: () => { try { return Number(fs.readFileSync(path.join(ctl, 'launches.txt'), 'utf8')); } catch { return 0; } },
    seen: () => { try { return fs.readFileSync(path.join(ctl, 'seen.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l)); } catch { return []; } },
    login: (extra = {}) => call('POST', '/api/login', { login: '123456', server: 'JustMarkets-Demo', password: 'secret-pw', symbol: 'XAUUSD.m', ...extra }),
    scenario: launchesNow => fs.writeFileSync(path.join(ctl, 'scenario.json'), JSON.stringify({ launches: launchesNow })),
    async stop() {
      fs.writeFileSync(path.join(ctl, 'halt'), '1');
      if (child.exitCode === null) { child.kill('SIGTERM'); await Promise.race([new Promise(r => child.once('exit', r)), delay(4000)]); }
      if (child.exitCode === null) child.kill('SIGKILL');
      fs.rmSync(home, { recursive: true, force: true });
    },
  };
  await until(async () => { try { return (await api.status()).tf === 'M5'; } catch { return false; } }, 15000, () => 'server to start\n' + logs);
  return api;
}

test('wrong password: stops by itself after two quick tries and does NOT keep retrying', { skip: SKIP, timeout: 60000 }, async () => {
  const sim = await boot([{ log: 'rejected', bridge: 'never' }]);
  try {
    const saved = await sim.login(); assert.equal(saved.ok, true); assert.equal(saved.idleStarting, true);
    const st = await until(async () => { const s = await sim.status(); return s.rejected && !s.idleStarting ? s : null; }, 30000, () => 'a final refusal\n' + sim.logs());
    assert.match(st.err, /did not accept/); assert.equal(st.retrying, false); assert.equal(st.conn, false);
    assert.equal(sim.launches(), 2, 'one try plus one to rule out a first-start glitch');
    await delay(1500); assert.equal(sim.launches(), 2, 'no endless retry after a refusal');
    // the person fixes the password in the app: ONE save, and it connects
    sim.scenario([{ log: 'authorized', bridge: 'ok' }]);
    await sim.login({ password: 'corrected-pw' });
    const ok = await until(async () => { const s = await sim.status(); return s.conn && !s.idleStarting ? s : null; }, 30000, () => 'connection after the fix\n' + sim.logs());
    assert.equal(ok.rejected, false); assert.equal(ok.err, '');
    assert.equal(sim.seen().at(-1).password, 'corrected-pw');
  } finally { await sim.stop(); }
});

test('password with stray spaces is trimmed before it reaches MT5', { skip: SKIP, timeout: 30000 }, async () => {
  const sim = await boot([{ log: 'authorized', bridge: 'ok' }]);
  try {
    await sim.login({ password: '  spaced-pw \n'.replace('\n', '') });
    await until(async () => (await sim.status()).conn, 20000, () => 'connection\n' + sim.logs());
    assert.equal(sim.seen()[0].password, 'spaced-pw'); assert.equal(sim.seen()[0].server, 'JustMarkets-Demo');
  } finally { await sim.stop(); }
});

test('reader stuck but broker accepted: only the reader is restarted, MT5 is not', { skip: SKIP, timeout: 30000 }, async () => {
  const sim = await boot([{ log: 'authorized', bridge: 'after-restart' }]);
  try {
    await sim.login();
    const seenPhase = new Set();
    const st = await until(async () => { const s = await sim.status(); if (s.phase) seenPhase.add(s.phase); return s.conn ? s : null; }, 25000, () => 'connection\n' + sim.logs());
    assert.equal(sim.launches(), 1, 'MT5 was started once; only the reader was restarted');
    assert.match(sim.logs(), /restarting the reader/); assert.equal(st.err, '');
    assert.ok([...seenPhase].some(p => /Broker accepted the login/.test(p)), [...seenPhase].join(' | '));
  } finally { await sim.stop(); }
});

test('data never arrives on the first try: the server starts MT5 again by itself', { skip: SKIP, timeout: 40000 }, async () => {
  const sim = await boot([{ log: 'authorized', bridge: 'never' }, { log: 'authorized', bridge: 'ok' }]);
  try {
    await sim.login();
    const st = await until(async () => { const s = await sim.status(); return s.conn ? s : null; }, 35000, () => 'connection on the second try\n' + sim.logs());
    assert.equal(sim.launches(), 2); assert.equal(st.err, ''); assert.equal(st.rejected, false);
    assert.match(sim.logs(), /Sign-in try 1\/2: bridge/);
  } finally { await sim.stop(); }
});

test('temporary failures: it backs off, reports "trying again", then connects without any new login', { skip: SKIP, timeout: 60000 }, async () => {
  const sim = await boot([{ log: 'noconnection', bridge: 'never' }, { log: 'noconnection', bridge: 'never' }, { log: 'authorized', bridge: 'ok' }], { KANAIRY_RETRY_BASE_MS: '2500' });
  try {
    await sim.login();
    const waiting = await until(async () => { const s = await sim.status(); return s.retrying ? s : null; }, 30000, () => 'a retry to be scheduled\n' + sim.logs());
    assert.equal(waiting.idleStarting, false); assert.equal(waiting.rejected, false); assert.ok(waiting.retryIn >= 0 && waiting.retryIn <= 3);
    assert.match(waiting.err, /could not reach your broker/); assert.match(waiting.err, /by itself/);
    assert.match(waiting.hint, /again by itself/); assert.equal(waiting.diag.kind, 'noconnection');
    const st = await until(async () => { const s = await sim.status(); return s.conn ? s : null; }, 30000, () => 'the automatic retry to connect\n' + sim.logs());
    assert.equal(sim.launches(), 3); assert.equal(st.err, ''); assert.equal(st.retrying, false);
  } finally { await sim.stop(); }
});

test('MT5 closing by itself is started again, no login needed', { skip: SKIP, timeout: 40000 }, async () => {
  const sim = await boot([{ log: 'authorized', bridge: 'ok' }]);
  try {
    await sim.login();
    await until(async () => (await sim.status()).conn, 20000, () => 'first connection\n' + sim.logs());
    fs.writeFileSync(path.join(sim.ctl, 'crash-now'), '1');
    await until(async () => sim.launches() >= 2, 20000, () => 'a second launch\n' + sim.logs());
    const st = await until(async () => { const s = await sim.status(); return s.conn && !s.idleStarting ? s : null; }, 25000, () => 'connection again\n' + sim.logs());
    assert.equal(st.err, ''); assert.match(sim.logs(), /Idle MT5 closed; starting it again/);
  } finally { await sim.stop(); }
});

test('another account is signing in: waits its turn, then goes ahead', { skip: SKIP, timeout: 40000 }, async () => {
  const sim = await boot([{ log: 'authorized', bridge: 'ok' }]);
  try {
    const lock = path.join(sim.home, 'mt5', '.start.lock');
    fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, name: 'someone-else', at: Date.now() }));
    const keep = setInterval(() => { try { const t = new Date(); fs.utimesSync(lock, t, t); } catch { /* released */ } }, 500);
    try {
      await sim.login();
      const waiting = await until(async () => { const s = await sim.status(); return /Waiting for another account/.test(s.phase) ? s : null; }, 10000, () => 'the waiting message\n' + sim.logs());
      assert.equal(waiting.idleStarting, true); assert.equal(sim.launches(), 0);
    } finally { clearInterval(keep); fs.rmSync(lock, { force: true }); }
    await until(async () => (await sim.status()).conn, 25000, () => 'connection once the other account finished\n' + sim.logs());
    assert.equal(sim.launches(), 1);
    await until(async () => !fs.existsSync(lock), 5000, 'the lock to be released after sign-in');
  } finally { await sim.stop(); }
});

test('read-only (investor) password is final, not an endless loop', { skip: SKIP, timeout: 30000 }, async () => {
  const sim = await boot([{ log: 'authorized', bridge: 'ok', trade: false }]);
  try {
    await sim.login();
    const st = await until(async () => { const s = await sim.status(); return s.rejected && !s.idleStarting ? s : null; }, 20000, () => 'a final answer\n' + sim.logs());
    assert.match(st.err, /does not permit expert trading/); assert.equal(st.retrying, false);
    await delay(1200); assert.equal(sim.launches(), 1);
  } finally { await sim.stop(); }
});

test('Start and Stop still work end to end', { skip: SKIP, timeout: 60000 }, async () => {
  const sim = await boot([{ log: 'authorized', bridge: 'ok' }]);
  try {
    await sim.login();
    await until(async () => { const s = await sim.status(); return s.conn && !s.idleStarting; }, 20000, () => 'ready\n' + sim.logs());
    assert.equal((await sim.call('POST', '/api/run', { on: true })).ok, true);
    const running = await until(async () => { const s = await sim.status(); return s.run && !s.starting ? s : null; }, 30000, () => 'running\n' + sim.logs());
    assert.equal(running.err, ''); assert.equal(sim.seen().at(-1).expert, 'GoldGridscalpingMT5');
    assert.equal((await sim.call('POST', '/api/run', { on: false })).ok, true);
    const idle = await until(async () => { const s = await sim.status(); return !s.run && s.conn && !s.idleStarting ? s : null; }, 30000, () => 'back to ready\n' + sim.logs());
    assert.equal(idle.err, '');
  } finally { await sim.stop(); }
});
