// Native GoldGrid controller. Never evaluates Kanairy/XML/Python trading strategies.
// One worker owns exactly one portable MT5 path, account, journal and signed app API.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { execFile, spawn } from 'node:child_process';
import { patchSection } from './mt5ini.js';
import { mt5Process } from './mt5proc.js';
import { seedServers } from './servers.js';
import { EA_NAME, TIMEFRAME, atomicJson, readJson, provisionTerminal, mergedUrls, loadDeals, analytics, feedFromDeal, iniText } from './goldgrid.js';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const HOME = process.env.KANAIRY_HOME || DIR, DATA = path.join(HOME, 'data');
const WIN = process.platform === 'win32';
// First sign-in of a fresh terminal can take well over 18 seconds on a small VPS.
const VERIFY_MS = Number(process.env.KANAIRY_VERIFY_MS) || 60000; // per attempt, two attempts
const START_MS = 40000;  // relaunch with GoldGrid attached: fail fast, never hang
const TRADE_GRACE_MS = 12000; // terminal is up but AlgoTrading still reports off
fs.mkdirSync(DATA, { recursive: true });
const CFG = path.join(HOME, 'config.json'), STATE = path.join(DATA, 'state.json');
const SECRET = path.join(DATA, 'secrets.json'), INI = path.join(DATA, 'goldgrid-start.ini');
const JOURNAL = path.join(DATA, 'goldgrid-deals.jsonl');
const WARM = path.join(DATA, 'warm.json');
const rnd = n => crypto.randomBytes(n).toString('hex');
const cfg = { appKey: rnd(16), appPort: 8766, appHost: '127.0.0.1', portable: true, allowLive: true,
  mt5Path: '', mt5DataDir: '', ...readJson(CFG, {}) };
// Never silently fall back to the shared terminal. The gateway supplies a private path.
if (cfg.mt5Path && !cfg.mt5DataDir) cfg.mt5DataDir = path.dirname(cfg.mt5Path);
atomicJson(CFG, cfg);
let S = { login: '', server: '', symbol: 'XAUUSD', hasPw: false, feed: [], events: [], cursor: 0, ...readJson(STATE, {}) };
S.tf = TIMEFRAME;
S.ea = { mode: 'goldgrid', engine: 'mt5', lang: 'ex5', name: EA_NAME, state: 'pending' };
S.feed = Array.isArray(S.feed) ? S.feed : []; S.events = Array.isArray(S.events) ? S.events : [];
if (!S.trackingFrom) { S.trackingFrom = Date.now(); S.feed = []; S.events = []; S.dealKeys = []; S.historyInitialized = false; }
const L = { run: false, starting: false, closing: false, idleStarting: false, up: false, stopped: false, error: '', revision: 0, busy: Promise.resolve(), child: null, monitor: null, shutting: false };
const save = () => atomicJson(STATE, S);
const log = (...s) => console.log(new Date().toISOString(), ...s);
function event(k, text, extra = {}, notify = false) {
  if (k === 'sys' && S.feed[0]?.k === 'sys' && S.feed[0].text === text) return S.feed[0];
  const item = { id: ++S.cursor, t: Date.now(), k, text, ...extra };
  S.feed.unshift(item); S.feed = S.feed.slice(0, 150);
  if (notify) { S.events.push(item); S.events = S.events.slice(-2000); }
  save(); return item;
}
function secret(plain) {
  if (plain !== undefined) {
    const salt = crypto.randomBytes(16), iv = crypto.randomBytes(12), key = crypto.scryptSync(cfg.appKey, salt, 32);
    const c = crypto.createCipheriv('aes-256-gcm', key, iv);
    const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
    atomicJson(SECRET, { salt: salt.toString('hex'), iv: iv.toString('hex'), tag: c.getAuthTag().toString('hex'), ct: ct.toString('hex') });
    return;
  }
  try {
    const j = readJson(SECRET), key = crypto.scryptSync(cfg.appKey, Buffer.from(j.salt, 'hex'), 32);
    const d = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(j.iv, 'hex')); d.setAuthTag(Buffer.from(j.tag, 'hex'));
    return Buffer.concat([d.update(Buffer.from(j.ct, 'hex')), d.final()]).toString('utf8');
  } catch { return ''; }
}
const exec = (cmd, args, timeout = 20000) => new Promise((resolve, reject) => {
  execFile(cmd, args, { timeout, windowsHide: true, maxBuffer: 2e6 }, (err, out, stderr) => {
    if (!err) return resolve(String(out).trim());
    const detail = String(stderr || out || '').trim();
    const reason = err.killed ? `timed out after ${timeout} ms${err.signal ? ` (signal ${err.signal})` : ''}`
      : err.code == null ? `was terminated${err.signal ? ` (signal ${err.signal})` : ''}`
      : `failed (exit ${String(err.code)})`;
    reject(new Error(detail || `${path.basename(cmd)} ${reason}. Check that the gateway account can access the private MT5 process.`));
  });
});
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function terminalUp() {
  if (!WIN || !cfg.mt5Path) return false;
  // Our own child is still alive: no need to start any helper process.
  if (L.child && L.child.exitCode === null && L.child.signalCode === null) return true;
  return (await mt5Process('count', cfg.mt5Path, cfg.pythonPath || 'python')) > 0;
}
function stopMonitor() {
  const child = L.monitor; L.monitor = null;
  if (child && child.exitCode === null) child.kill();
}
async function killTerminal() {
  stopMonitor();
  atomicJson(path.join(DATA, 'monitor.json'), { up: false, at: Date.now() / 1000, err: 'Terminal stopped', login: S.login, server: S.server, symbol: S.symbol });
  if (!WIN) { L.up = false; L.stopped = true; return; }
  if (!cfg.mt5Path || cfg.portable !== true) throw new Error('Refusing to stop a non-private MT5 terminal. Use the multi-user gateway.');
  if (L.stopped) { L.up = false; return; }
  const owned = L.child;
  if (owned?.pid) {
    if (owned.exitCode === null) {
      try { owned.kill(); } catch (e) { throw new Error(`Could not stop this worker's private MT5 process (${e.message}).`); }
      const exited = owned.exitCode !== null || await Promise.race([
        new Promise(resolve => owned.once('exit', () => resolve(true))), sleep(5000).then(() => false)
      ]);
      if (!exited) throw new Error(`Could not stop this worker's private MT5 process (PID ${owned.pid}) within 5 seconds.`);
    }
    L.child = null; L.up = false; L.stopped = true; return;
  }
  if (!(await terminalUp())) { L.up = false; L.stopped = true; return; }
  await mt5Process('kill', cfg.mt5Path, cfg.pythonPath || 'python');
  for (let n = 0; n < 12; n++) { if (!(await terminalUp())) { L.up = false; L.stopped = true; return; } await sleep(250); }
  throw new Error('MT5 is still running. Stop was not confirmed; check the VPS process permissions.');
}
function install() {
  if (!cfg.mt5DataDir || cfg.portable !== true) throw new Error('A private portable MT5 directory is required. Start vps/gateway.js.');
  const result = provisionTerminal(cfg.mt5DataDir, path.join(DIR, '..', 'mt5'));
  try { seedServers(cfg.mt5DataDir, cfg.mt5Source); } catch (e) { log('Broker server list not copied:', e.message); }
  S.ea.state = 'ok'; S.ea.sha256 = result.sha256; save(); return result;
}
// Startup profiles must not silently restore old charts: every restored chart is another GoldGrid copy.
function cleanManagedCharts() {
  const root = path.join(cfg.mt5DataDir, 'Profiles', 'Charts');
  const walk = dir => {
    if (!fs.existsSync(dir)) return;
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, item.name);
      if (item.isDirectory()) walk(file);
      else if (/\.chr$/i.test(item.name)) fs.unlinkSync(file); // this terminal is private: only the StartUp chart may exist
    }
  };
  walk(root);
  // Prevent an old default chart template from attaching another Expert on a new chart.
  for (const base of ['Profiles/Templates', 'profiles/templates', 'templates']) {
    const file = path.join(cfg.mt5DataDir, base, 'default.tpl');
    if (fs.existsSync(file) && /<expert>|KanairyEA|GoldGridscalpingMT5/i.test(iniText(fs.readFileSync(file)))) fs.renameSync(file, file + '.goldgrid-disabled');
  }
}
function writeStart(trade, attach = trade) {
  const common = path.join(cfg.mt5DataDir, 'config', 'common.ini'), old = fs.readFileSync(common);
  const flags = { Enabled: trade ? 1 : 0, AllowLiveTrading: trade ? 1 : 0, AllowDllImport: 0, Account: 1, Profile: 1, WebRequest: 1, WebRequestUrl: mergedUrls(old) };
  fs.writeFileSync(common, patchSection(old, 'Experts', flags));
  const lines = ['[Common]', `Login=${S.login}`, `Password=${secret()}`, `Server=${S.server}`, 'NewsEnable=0', '[Experts]',
    ...Object.entries(flags).map(([k, v]) => `${k}=${v}`), '[StartUp]', `Symbol=${S.symbol}`, `Period=${TIMEFRAME}`];
  if (attach) {
    lines.push(`Expert=${EA_NAME}`);
    const preset = path.join(DIR, '..', 'mt5', EA_NAME + '.set');
    if (fs.existsSync(preset)) {
      const dest = path.join(cfg.mt5DataDir, 'MQL5', 'Presets', EA_NAME + '.set');
      fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.copyFileSync(preset, dest);
      lines.push(`ExpertParameters=${EA_NAME}.set`);
    }
  }
  fs.writeFileSync(INI, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(lines.join('\r\n') + '\r\n', 'utf16le')]), { mode: 0o600 });
  cleanManagedCharts();
}
function monitorEnv() {
  return { ...process.env, KANAIRY_DATA: DATA, KANAIRY_MT5_PATH: cfg.mt5Path, KANAIRY_LOGIN: S.login,
    KANAIRY_SERVER: S.server, KANAIRY_SYMBOL: S.symbol, KANAIRY_PORTABLE: '1', KANAIRY_SINCE: String(S.trackingFrom / 1000), PYTHONUNBUFFERED: '1' };
}
function startMonitor() {
  if (L.shutting || L.monitor?.exitCode === null) return;
  const child = spawn(cfg.pythonPath || 'python', ['-u', path.join(DIR, 'goldgrid-monitor.py')], { cwd: DIR, env: monitorEnv(), stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
  L.monitor = child;
  child.stderr.on('data', d => { L.monitorError = String(d).trim().slice(-400); log('monitor:', L.monitorError); });
  child.on('error', e => { L.monitorError = 'Trade monitor unavailable: ' + e.message + '. Install 64-bit Python and pip install -r requirements.txt on the VPS.'; });
  child.on('exit', () => { if (L.monitor === child) L.monitor = null; });
}
function snapshot() {
  // Unlike durable account state, live telemetry must NEVER recover an old .bak snapshot.
  let m = {}; try { m = JSON.parse(fs.readFileSync(path.join(DATA, 'monitor.json'), 'utf8')); } catch { /* offline */ }
  const fresh = m.up === true && Date.now() / 1000 - Number(m.at || 0) < 12;
  return { ...m, up: fresh && String(m.login) === S.login && String(m.server).toLowerCase() === S.server.toLowerCase() && m.symbol === S.symbol };
}
async function spawnTerminal(trade, rev, attach = trade) {
  if (rev !== L.revision) return false;
  if (!WIN) throw new Error('MT5 execution requires the Windows VPS. No trading process was started on this sandbox.');
  if (!fs.existsSync(cfg.mt5Path)) throw new Error('Your private MT5 copy is not ready. Wait for provisioning or run fix-everything.bat.');
  if (!L.stopped) await killTerminal();
  if (rev !== L.revision) return false;
  install(); writeStart(trade, attach);
  try { fs.unlinkSync(path.join(DATA, 'monitor.json')); } catch { /* no snapshot */ }
  const child = spawn(cfg.mt5Path, ['/portable', '/config:' + INI], { detached: true, stdio: 'ignore' });
  await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
  L.child = child; child.unref();
  if (rev !== L.revision) { await killTerminal(); return false; }
  L.up = true; L.stopped = false; startMonitor();
  // Startup config contains the broker password. Unique inode/name is not reused until terminal restart.
  const birth = fs.statSync(INI).mtimeMs;
  setTimeout(() => { try { if (fs.statSync(INI).mtimeMs === birth) fs.unlinkSync(INI); } catch { /* gone */ } }, 90000).unref();
  return true;
}
function validateAccount(m) {
  if (!Number.isInteger(Number(m.tradeMode))) throw new Error('The monitor did not verify the account type. Update the monitor before starting.');
  if (Number(m.tradeMode) === 2 && cfg.allowLive !== true) throw new Error('This is a real-money account. Live trading is disabled in gateway.json (allowLive=false). Test on demo first.');
  if (m.accountTradeAllowed !== true) throw new Error('This broker account does not permit expert trading. Check the password and broker permissions.');
}
const TRANSIENT = /10005|IPC|timeout|not running|disconnected|terminal_info|account_info/i;
async function verifyAccount(rev) {
  // Reuse a fresh, identity-matched idle connection prepared after saving credentials.
  const alreadyUp = snapshot();
  if (alreadyUp.up) { validateAccount(alreadyUp); return true; }
  let why = '';
  // A brand-new MT5 copy often stalls once on its first launch (self-update, first-run setup).
  // Restart it once by itself instead of asking the user to tap Save again.
  for (let attempt = 0; attempt < 2; attempt++) {
    if (!(await spawnTerminal(false, rev))) return false;
    const deadline = Date.now() + VERIFY_MS;
    while (Date.now() < deadline && rev === L.revision) {
      const m = snapshot();
      if (m.up) { validateAccount(m); return true; }
      await sleep(1000);
    }
    if (rev !== L.revision) return false;
    why = String(snapshot().err || L.monitorError || '');
    log(`Verification attempt ${attempt + 1} failed:`, why || 'no telemetry');
    // "Wrong password" is only true when MT5 answered and refused: that is not retried.
    if (!TRANSIENT.test(why || 'timeout')) break;
  }
  if (TRANSIENT.test(why || 'timeout')) throw new Error('MT5 on the server is not responding yet. The server may be busy or short of memory. Wait one minute, then tap Save again.');
  throw new Error('Your broker did not accept the sign-in. Check the login number, password and exact server name, then tap Save again.');
}
const enqueue = fn => { const next = L.busy.then(fn, fn); L.busy = next.catch(() => {}); return next; };
function credentialsReady() {
  if (!S.login || !S.server || !S.hasPw || !secret()) throw new Error('Save a valid broker login, server and password in Account first.');
}
function requestStart() {
  credentialsReady();
  if (L.closing) throw new Error('Close all is still in progress. Wait for the broker result.');
  if (L.idleStarting) throw new Error('MT5 is signing in with your saved broker account. Wait until Live shows MT5 ready; you do not need to enter the login again.');
  if (L.starting || L.run) return { ok: true, run: L.run, starting: L.starting };
  const rev = ++L.revision; L.starting = true; L.run = false; L.error = '';
  event('sys', `Starting ${EA_NAME} on ${S.symbol} ${TIMEFRAME}`);
  enqueue(async () => {
    try {
      if (!(await verifyAccount(rev)) || rev !== L.revision) return;
      ingest(); S.historyInitialized = true; save();
      if (!(await spawnTerminal(true, rev)) || rev !== L.revision) return;
      // Monitor identity checks must pass again after enabling the EA.
      const deadline = Date.now() + START_MS;
      let blocked = false, upAt = 0;
      while (Date.now() < deadline && rev === L.revision) {
        const m = snapshot();
        if (m.up) {
          upAt = upAt || Date.now();
          if (Number(m.tradeMode) === 2 && !cfg.allowLive) throw new Error('Unexpected real-money account after restart; stopping terminal.');
          // AlgoTrading can report off for a few seconds while the terminal is still loading.
          if (m.tradeAllowed === true) { L.run = true; L.starting = false; L.error = ''; event('sys', `${EA_NAME} started on ${TIMEFRAME}`); return; }
          blocked = true;
          if (Date.now() - upAt > TRADE_GRACE_MS) break;
        }
        await sleep(1000);
      }
      if (rev === L.revision) throw new Error(blocked ? 'AlgoTrading is disabled in the private terminal or broker permissions. GoldGrid was stopped.' : 'MT5 did not come back after Start, so the bot was stopped. Press Start to try again.');
    } catch (e) {
      if (rev === L.revision) {
        L.error = String(e.message); L.run = false; L.starting = false;
        try { await killTerminal(); } catch (stopError) { L.error += ' Stop failed: ' + stopError.message; }
        event('sys', L.error);
        // Go back to the signed-in idle terminal so Start works again at once.
        const why = L.error;
        try { if (WIN && !L.closing) { launchIdle(); L.error = why; } } catch { /* credentials missing */ }
      }
    }
  });
  return { ok: true, run: false, starting: true };
}
async function requestStop(warm = true) {
  ++L.revision; L.starting = false; L.idleStarting = false;
  // Do not wait for an account verification timeout; cancellation changes revision immediately.
  await killTerminal(); L.run = false; L.error = '';
  event('sys', 'GoldGrid stopped. MT5 will stay connected in idle mode; existing positions and broker-side SL/TP remain.');
  const prepared = warm && WIN && S.login && S.hasPw && secret() ? launchIdle() : {};
  return { ok: true, run: false, starting: false, ...prepared };
}
// First launch of a fresh MT5 copy is slow (first-run setup, self-update). Do it ahead of time, once,
// while nobody is waiting, so the user's broker sign-in later takes only a few seconds.
async function warmUp(rev) {
  if (!WIN || L.shutting || fs.existsSync(WARM) || !cfg.mt5Path || !fs.existsSync(cfg.mt5Path)) return;
  if (!L.stopped) await killTerminal();
  if (rev !== L.revision) return;
  install();
  const child = spawn(cfg.mt5Path, ['/portable'], { detached: true, stdio: 'ignore' });
  await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
  L.child = child; child.unref(); L.up = true; L.stopped = false;
  log('Warming up this private MT5 copy (one time).');
  let done = true;
  for (let n = 0; n < 30; n++) { if (rev !== L.revision || L.shutting) { done = false; break; } await sleep(1000); }
  await killTerminal();
  if (done) atomicJson(WARM, { at: Date.now() });
}
function markWarm() { try { if (!fs.existsSync(WARM)) atomicJson(WARM, { at: Date.now() }); } catch { /* optional */ } }
function launchIdle() {
  credentialsReady();
  if (L.run || L.starting || L.idleStarting) return { ok: true, run: L.run, starting: L.starting, idleStarting: L.idleStarting };
  const rev = ++L.revision; L.idleStarting = true; L.error = '';
  enqueue(async () => {
    try {
      if (!(await verifyAccount(rev)) || rev !== L.revision) return;
      L.error = ''; markWarm();
      event('sys', 'MT5 account is connected and verified. GoldGrid is installed on M5 and remains stopped until Start.');
    } catch (e) {
      if (rev === L.revision) {
        L.error = String(e.message);
        try { await killTerminal(); } catch (stopError) { L.error += ' Stop failed: ' + stopError.message; }
        event('sys', L.error);
      }
    } finally { if (rev === L.revision) L.idleStarting = false; }
  });
  return { ok: true, run: false, starting: false, idleStarting: true };
}
let journalCache = { size: -1, time: -1, deals: [] };
function accountDeals() {
  try {
    const stat = fs.statSync(JOURNAL);
    if (stat.size !== journalCache.size || stat.mtimeMs !== journalCache.time) journalCache = { size: stat.size, time: stat.mtimeMs, deals: loadDeals(JOURNAL) };
  } catch { journalCache = { size: -1, time: -1, deals: [] }; }
  return journalCache.deals.filter(d => String(d.login) === S.login && String(d.server).toLowerCase() === S.server.toLowerCase() && d.symbol === S.symbol && d.expert === true && Number(d.time) >= S.trackingFrom);
}
function ingest() {
  const deals = accountDeals(), seen = new Set(S.dealKeys || []);
  const init = !S.historyInitialized;
  for (const d of deals) {
    const key = `${d.login}:${d.server}:${d.ticket}`;
    if (seen.has(key)) continue;
    seen.add(key);
    // Historic recovery contributes to analytics but must not fire stale trade notifications.
    if (!init) {
      const f = feedFromDeal(d); event(f.k, f.text, f, true);
    }
  }
  const keys = [...seen];
  if (keys.length !== (S.dealKeys || []).length || (init && snapshot().up)) {
    S.dealKeys = keys; if (snapshot().up) S.historyInitialized = true; save();
  }
}
function currentStatus() {
  ingest(); const m = snapshot(), a = analytics(accountDeals()), day = new Date().toISOString().slice(0, 10);
  const today = a.series.find(r => r.day === day) || { wins: 0, losses: 0, breakeven: 0, netPnl: 0 };
  const todayOpens = accountDeals().filter(d => [0, 2].includes(Number(d.entry)) && new Date(Number(d.time)).toISOString().slice(0, 10) === day).length;
  const state = L.starting ? 'Starting MT5 and verifying broker account…' : L.idleStarting ? 'Signing into MT5 with your saved broker login…' : L.run ? '' : m.up ? 'MT5 is ready. Press Start to enable GoldGrid.' : 'GoldGrid is installed on M5. Waiting for the saved MT5 account to connect.';
  return { run: L.run, starting: L.starting, idleStarting: L.idleStarting, closing: L.closing, conn: m.up, mt5Up: L.up, sym: S.symbol, tf: TIMEFRAME,
    age: m.at ? Math.round(Date.now() / 1000 - m.at) : -1,
    bid: m.bid || 0, ask: m.ask || 0, bal: m.balance || 0, eq: m.equity || 0, spread: m.spread || 0,
    pos: m.up && Array.isArray(m.pos) ? m.pos : [], pendingOrders: m.up ? (m.orders || []).length : null,
    dayPnl: today.netPnl, dayTrades: todayOpens, wins: today.wins, losses: today.losses, breakeven: today.breakeven,
    err: L.error || (L.run && !m.up ? 'Trade telemetry is offline. Check the VPS monitor.' : ''), hint: state,
    ea: { ...S.ea, running: L.run, log: L.error, inputs: [], hasPreset: false, verifiedStrategy: false },
    info: { login: S.login, server: S.server, symbol: S.symbol, tf: TIMEFRAME, hasPw: !!S.hasPw,
      allowLive: !!cfg.allowLive, mt5Ready: !!cfg.mt5Path && fs.existsSync(cfg.mt5Path), portable: !!cfg.portable },
    cfg: {}, strategy: EA_NAME, filter: {}, mon: { up: m.up, err: m.err || '' } };
}
async function closeAll() {
  if (L.closing) return { ok: true, run: false, closing: true };
  await requestStop(false); credentialsReady();
  const rev = ++L.revision; L.closing = true;
  enqueue(async () => {
    try {
      if (!(await spawnTerminal(false, rev))) throw new Error('Close all was cancelled.');
      for (let n = 0; n < 45 && !snapshot().up && rev === L.revision; n++) await sleep(1000);
      if (rev !== L.revision || !snapshot().up) throw new Error('Broker connection could not be verified; positions were not closed.');
      // Enable external close requests but attach NO expert, so GoldGrid cannot reopen positions.
      if (!(await spawnTerminal(true, rev, false))) throw new Error('Close all was cancelled.');
      for (let n = 0; n < 45 && !snapshot().up && rev === L.revision; n++) await sleep(1000);
      if (rev !== L.revision || !snapshot().up) throw new Error('Broker connection could not be reverified; positions were not closed.');
      const output = await exec(cfg.pythonPath || 'python', [path.join(DIR, 'goldgrid-close.py'), cfg.mt5Path, S.login, S.server], 60000);
      const result = JSON.parse(output);
      if (!result.ok) throw new Error(result.error || 'Broker rejected one or more close requests.');
      event('sys', `Close all completed: ${result.closed} positions closed, ${result.cancelled} pending orders cancelled.`);
      return { ...result, run: false, starting: false };
    } finally { if (rev === L.revision) await killTerminal(); }
  }).catch(e => { L.error = 'Close all: ' + e.message; event('sys', L.error); }).finally(() => { L.closing = false; try { if (WIN && !L.shutting) launchIdle(); } catch { /* credentials missing */ } });
  return { ok: true, run: false, starting: false, closing: true };
}
const seen = new Map();
function authorized(req, body) {
  const ts = Number(req.headers['x-ts']), nonce = String(req.headers['x-nonce'] || ''), sig = String(req.headers['x-sig'] || '');
  if (!ts || !nonce || Math.abs(Date.now() - ts) > 60000 || !/^[a-f0-9]{64}$/.test(sig)) return false;
  const expected = crypto.createHmac('sha256', cfg.appKey).update(`${ts}\n${nonce}\n${req.method}\n${req.url}\n${body}`).digest('hex');
  if (!crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(sig)) || seen.has(sig)) return false;
  for (const [k, t] of seen) if (Date.now() - t > 130000) seen.delete(k);
  seen.set(sig, ts); return true;
}
const send = (res, status, data) => {
  const text = JSON.stringify(data); res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(text) }); res.end(text);
};
async function readBody(req) {
  let n = 0, chunks = [];
  for await (const chunk of req) { n += chunk.length; if (n > 128000) throw new Error('Request body too large.'); chunks.push(chunk); }
  return Buffer.concat(chunks).toString('utf8');
}
const server = http.createServer(async (req, res) => {
  try {
    const body = await readBody(req);
    if (!authorized(req, body)) return send(res, 401, { ok: false, error: 'unauthorized' });
    const u = new URL(req.url, 'http://localhost'), j = body ? JSON.parse(body) : {};
    if (req.method === 'GET') {
      if (u.pathname === '/api/status') return send(res, 200, currentStatus());
      if (u.pathname === '/api/feed') { ingest(); return send(res, 200, S.feed); }
      if (u.pathname === '/api/analytics') { ingest(); return send(res, 200, analytics(accountDeals())); }
      if (u.pathname === '/api/events') {
        ingest();
        if (u.searchParams.get('after') === 'latest') return send(res, 200, { ok: true, events: [], cursor: S.cursor });
        const after = Number(u.searchParams.get('after') || 0);
        if (!Number.isSafeInteger(after) || after < 0) return send(res, 400, { ok: false, error: 'Invalid event cursor.' });
        return send(res, 200, { ok: true, events: S.events.filter(e => e.id > after), cursor: S.cursor });
      }
      return send(res, 404, { ok: false, error: 'Unknown endpoint.' });
    }
    if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'Use GET for reads and POST for changes.' });
    if (u.pathname === '/api/run') {
      if (typeof j.on !== 'boolean') return send(res, 400, { ok: false, error: 'on must be a boolean.' });
      return send(res, 200, j.on ? requestStart() : await requestStop());
    }
    if (u.pathname === '/api/kill') return send(res, 200, await closeAll());
    if (u.pathname === '/api/launch') return send(res, 200, launchIdle());
    if (u.pathname === '/api/login') {
      if (j.clear) {
        await requestStop(false);
        S.login = ''; S.server = ''; S.hasPw = false;
        S.feed = []; S.events = []; S.dealKeys = []; S.historyInitialized = false; S.trackingFrom = Date.now();
        for (const file of [SECRET, SECRET + '.bak', INI]) try { fs.unlinkSync(file); } catch { /* absent */ }
      } else {
        // Keyboards sometimes add a trailing space; MT5 passwords never start or end with one.
        if (j.password !== undefined) j.password = String(j.password).trim();
        const login = String(j.login || '').trim(), host = String(j.server || '').trim(), symbol = String(j.symbol || S.symbol || 'XAUUSD').trim();
        if (!/^\d{1,20}$/.test(login) || !/^[^\r\n\x00-\x1f]{1,120}$/.test(host) || !/^[A-Za-z0-9._#-]{1,40}$/.test(symbol)) throw new Error('Invalid broker login, server or symbol.');
        const changed = login !== S.login || host !== S.server;
        if (j.password !== undefined && /[\r\n\x00]/.test(String(j.password))) throw new Error('The broker password cannot contain line breaks.');
        if (changed && !j.password) throw new Error('Enter the password when changing broker accounts.');
        const symbolChanged = symbol !== S.symbol;
        const passwordChanged = !!j.password && String(j.password) !== secret();
        // Resubmitting a saved account must reuse its verified idle terminal. Restarting it on
        // every Save creates a fresh 18-second login race and can turn a healthy session into a timeout.
        if (changed || symbolChanged || passwordChanged) await requestStop(false);
        if (passwordChanged) secret(String(j.password));
        if (changed || symbolChanged) {
          S.feed = []; S.events = []; S.dealKeys = []; S.historyInitialized = false; S.trackingFrom = Date.now();
        }
        S.login = login; S.server = host; S.symbol = symbol; S.hasPw = !!secret();
      }
      S.tf = TIMEFRAME; save(); install();
      const ready = WIN && S.login && S.hasPw && secret() ? launchIdle() : { ok: true, idleStarting: false };
      // Answer at once. Sign-in continues here and /api/status reports the result.
      const verified = WIN && snapshot().up && !L.idleStarting;
      return send(res, 200, { ok: true, engine: EA_NAME, tf: TIMEFRAME, verified, conn: verified, idleStarting: !!ready.idleStarting,
        info: { login: S.login, server: S.server, symbol: S.symbol, tf: TIMEFRAME, hasPw: !!S.hasPw,
          allowLive: !!cfg.allowLive, mt5Ready: !!cfg.mt5Path && fs.existsSync(cfg.mt5Path), portable: !!cfg.portable } });
    }
    // Legacy import/signal/XML APIs are disabled; they must not activate a second engine.
    if (/^\/api\/(ea|signal|strategy|cfg|filter)/.test(u.pathname)) return send(res, 410, { ok: false, error: 'This build uses the bundled GoldGrid EA on M5 only.' });
    return send(res, 404, { ok: false, error: 'Unknown endpoint.' });
  } catch (e) { if (!res.headersSent) send(res, 400, { ok: false, error: String(e.message || e) }); }
});
server.requestTimeout = 90000;
server.on('error', e => { log('Worker API error:', e.message); process.exitCode = 1; });
// Fail closed after upgrades or worker crashes: do not restore old trading state on restart.
try { await killTerminal(); install(); } catch (e) { L.error = e.message; log('Setup:', e.message); }
server.listen(cfg.appPort, cfg.appHost, () => {
  log(`${EA_NAME} ${TIMEFRAME} controller on ${cfg.appHost}:${cfg.appPort}. Trading is stopped.`);
  if (WIN && S.login && S.server && S.hasPw && secret()) launchIdle();
  else if (WIN) { const rev = L.revision; enqueue(() => warmUp(rev)).catch(e => log('Warm-up skipped:', e.message)); }
});
let checking = false, lastInstall = 0;
const timer = setInterval(async () => {
  if (checking) return; // never stack slow process checks
  checking = true;
  try {
    ingest();
    if ((L.run || L.starting || L.idleStarting) && !L.monitor && L.up) startMonitor();
    if (WIN && L.up && !(await terminalUp())) {
      L.up = false; L.stopped = true;
      if (L.run) { L.run = false; L.error = 'MT5 exited. Trading stopped; press Start after checking the VPS.'; event('sys', L.error); }
    }
    if (!L.up && !L.starting && !L.idleStarting && !L.closing && Date.now() - lastInstall > 60000) { lastInstall = Date.now(); install(); }
  } catch (e) { log('Background check:', e.message); } // retried in 5 s; not a user problem
  finally { checking = false; }
}, 5000);
let stopping = false;
async function shutdown() {
  if (stopping) return; stopping = true; L.shutting = true; ++L.revision;
  clearInterval(timer); server.close();
  try { await killTerminal(); } catch (e) { log('Shutdown:', e.message); }
  try { fs.unlinkSync(INI); } catch { /* already removed */ }
  process.exit(0);
}
process.on('SIGTERM', shutdown); process.on('SIGINT', shutdown);
