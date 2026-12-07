// Talks to your Kanairy server on the VPS through the Android app (signed requests).
// A browser without Android is an explicitly labelled demo, never live trading data.
import { HOST } from './host.js';
const N = window.Android || null;
const T = N ? N.token() : '';
export const native = !!N;
const parse = (s, d) => { try { return JSON.parse(s); } catch { return d; } };
const emptyVps = () => ({ url: '', hasKey: false, user: '' });

// ---------- request plumbing / account isolation ----------
let seq = 0, generation = 0, statusRevision = 0, notificationsStarted = false;
const pend = new Map(), sessionListeners = new Set();
window.__vpsCb = (id, status, text) => { const f = pend.get(id); if (f) { pend.delete(id); f({ status, text }); } };
// Read the durable native identity before the first screen renders; otherwise the user sees an empty code form on every cold start.
const initialVps = N ? (parse(N.vpsInfo(T), emptyVps()) || emptyVps()) : emptyVps();
function req(method, path, body) {
  const session = generation;
  return new Promise(res => {
    if (!N) { res({ status: 0, text: '', stale: false }); return; }
    const id = ++seq;
    const to = setTimeout(() => { pend.delete(id); res({ status: 0, text: 'timeout', stale: session !== generation }); }, 30000);
    pend.set(id, r => { clearTimeout(to); res({ ...r, stale: !!r.stale || session !== generation }); });
    try { N.vps(T, id, method, path, body ? JSON.stringify(body) : ''); }
    catch { const finish = pend.get(id); pend.delete(id); finish({ status: 0, text: '' }); }
  });
}
const C = { status: {}, feed: [], link: N ? (initialVps.hasKey && initialVps.user ? 'offline' : 'unconfigured') : 'ok', vps: initialVps, n: 0, bad: 0, fail: 0, why: '', busy: null };
function resetSession() {
  generation++; statusRevision++; notificationsStarted = false;
  // Resolve old callers promptly; late native callbacks no longer have a recipient.
  for (const finish of pend.values()) finish({ status: 0, text: '', stale: true });
  pend.clear();
  Object.assign(C, { status: {}, feed: [], link: N ? 'unconfigured' : 'ok', vps: emptyVps(), n: 0, bad: 0, fail: 0, why: '', busy: null });
  for (const listener of sessionListeners) listener();
}
function startNotifications() {
  if (!notificationsStarted && typeof N?.notifications === 'function') {
    try { N.notifications(T, true); notificationsStarted = true; } catch { /* optional native capability */ }
  }
}
// One lost answer is not "offline". Only three in a row (about 8 seconds) are, and the reason is kept for the screen.
const lose = why => { C.why = why; if (++C.fail >= 3 || C.link !== 'ok') C.link = 'offline'; };
const reason = r => { const e = parse(r.text, null)?.error; return typeof e === 'string' && e ? e : r.status === 0 ? 'Cannot reach the server. Check your internet' : 'The server answered with an error (' + r.status + ')'; };
async function poll() {
  if (!N || C.busy) return;
  const session = generation, revision = statusRevision, busy = {};
  C.busy = busy;
  try {
    const vps = parse(N.vpsInfo(T), emptyVps()) || emptyVps();
    // Also invalidate if the native account changed outside this module.
    if (C.vps.user && C.vps.user !== vps.user) { resetSession(); return; }
    C.vps = vps;
    if (C.vps.url !== HOST) { N.saveVps(T, HOST, ''); C.vps.url = HOST; }
    if (!C.vps.hasKey || !C.vps.user) { C.link = 'unconfigured'; C.status = {}; C.feed = []; return; }
    const r = await req('GET', '/api/status');
    if (r.stale || session !== generation) return;
    if (r.status === 200) {
      const status = parse(r.text, null);
      if (!status || typeof status !== 'object' || Array.isArray(status) || status.ok === false) { lose('The server sent an unreadable answer'); return; }
      C.link = 'ok'; C.bad = 0; C.fail = 0; C.why = '';
      if (revision === statusRevision) C.status = status;
      startNotifications();
      // The Java notification service owns /api/events and its cursor. UI feed is separate.
      if (C.n++ % 2 === 0) {
        const f = await req('GET', '/api/feed');
        if (f.stale || session !== generation) return;
        if (f.status === 200) { const items = parse(f.text, []); C.feed = Array.isArray(items) ? items : []; }
      }
    } else if (r.status === 401) { if (++C.bad >= 2) C.link = 'badcode'; }
    else if (r.status === 429) C.link = 'locked';
    else lose(reason(r));
  } catch { if (session === generation) lose('Cannot reach the server'); }
  finally { if (C.busy === busy) C.busy = null; }
}
if (N) { setInterval(poll, 2500); poll(); }

// ---------- demo (preview only) ----------
const demo = { ea: { mode: 'goldgrid', name: 'GoldGridscalpingMT5' }, run: false, pos: [], feed: [], pnl: 0, trades: 0, wins: 0, losses: 0, breakeven: 0, cfg: {}, strat: null, login: '', server: '', hasPw: false, symbol: 'XAUUSD', series: [] };
function demoTick() {
  if (!demo.run) return;
  if (Math.random() < .35 && demo.pos.length < 3) {
    const buy = Math.random() < .5, p = 2314 + Math.random() * 3;
    demo.pos.push([Date.now(), buy ? 0 : 1, 0.01, p, p - 1.1, p + 1.6, 0]);
    demo.feed.unshift({ t: Date.now(), k: 'open', text: (buy ? 'BUY' : 'SELL') + ' opened', side: buy ? 'buy' : 'sell', lots: 0.01, price: p, profit: 0 });
  }
  demo.pos.forEach(p => { p[6] = +(p[6] + (Math.random() - .42) * .9).toFixed(2); });
  if (demo.pos.length && Math.random() < .45) {
    const p = demo.pos.shift();
    demo.pnl += p[6]; demo.trades++;
    if (p[6] > 0) demo.wins++; else if (p[6] < 0) demo.losses++; else demo.breakeven++;
    demo.feed.unshift({ t: Date.now(), k: 'close', text: (p[1] ? 'SELL' : 'BUY') + ' closed', side: p[1] ? 'sell' : 'buy', lots: p[2], price: p[3], profit: p[6] });
    const day = new Date().toISOString().slice(0, 10);
    let row = demo.series.find(r => r.day === day);
    if (!row) { row = { day, trades: 0, wins: 0, losses: 0, breakeven: 0, winRate: 0, cumulativeWinRate: 0 }; demo.series.push(row); }
    row.trades++; if (p[6] > 0) row.wins++; else if (p[6] < 0) row.losses++; else row.breakeven++;
    row.winRate = row.wins / row.trades * 100; row.cumulativeWinRate = demo.wins / demo.trades * 100;
  }
  demo.feed = demo.feed.slice(0, 40);
}
if (!N) setInterval(demoTick, 1800);

// ---------- public API ----------
const LINK_TEXT = { unconfigured: 'Enter your code in the Connect tab first', offline: 'Cannot reach the server. Check your internet, or tell the owner the server may be off', badcode: 'That code is not recognised. Check it in the Connect tab', locked: 'Too many wrong codes. Try again in 10 minutes' };
const linkOk = () => { if (!N || C.link === 'ok') return true; B.onError(LINK_TEXT[C.link] || 'Server not connected'); return false; };
const staleResult = () => ({ ok: false, error: 'Account changed. Please try again.' });
function result(r) {
  if (r.stale) return staleResult();
  const data = parse(r.text, null);
  if (r.status >= 200 && r.status < 300 && data?.ok === true) return data;
  return { ok: false, error: typeof data?.error === 'string' ? data.error : r.status === 0 ? 'No answer from the server. Check your connection and try again.' : 'Server rejected the request (' + r.status + ').' };
}
async function command(path, body, on) {
  if (!linkOk()) return { ok: false, error: LINK_TEXT[C.link] || 'Server not connected' };
  const session = generation;
  const r = await req('POST', path, body);
  if (r.stale || session !== generation) return staleResult();
  const data = result(r);
  if (!data.ok) { B.onError(data.error); return { ok: false, error: data.error }; }
  statusRevision++;
  if (typeof data.run === 'boolean') C.status.run = data.run;
  if (typeof data.starting === 'boolean') C.status.starting = data.starting;
  if (typeof data.closing === 'boolean') C.status.closing = data.closing;
  if (typeof data.conn === 'boolean') C.status.conn = data.conn;
  poll();
  return { ok: true, error: null };
}

export const B = {
  onError: () => {},
  session: () => generation,
  onSessionChange(fn) { sessionListeners.add(fn); return () => sessionListeners.delete(fn); },
  link: () => C.link,
  why: () => C.why,
  linkOk,
  vps: () => C.vps,
  status() {
    if (!N) return { link: 'ok', demo: true, svc: true, run: demo.run, starting: false, conn: true, ea: demo.ea, sym: 'XAUUSD', tf: 'M5', bal: 10000 + demo.pnl, eq: 10000 + demo.pnl + demo.pos.reduce((a, p) => a + p[6], 0), pos: demo.pos, dayPnl: +demo.pnl.toFixed(2), dayTrades: demo.trades, wins: demo.wins, losses: demo.losses, breakeven: demo.breakeven, signal: 'WAIT', err: '', strategy: demo.strat ? demo.strat.name : '' };
    return { ...C.status, link: C.link, run: C.link === 'ok' && !!C.status.run, starting: C.link === 'ok' && !!C.status.starting, closing: C.link === 'ok' && !!C.status.closing, conn: C.link === 'ok' && !!C.status.conn, strategy: C.link === 'ok' ? (C.status.strategy || '') : '' };
  },
  feed: () => (N ? C.feed : demo.feed),
  info: () => (N ? (C.status.info || {}) : { login: demo.login, server: demo.server, hasPw: demo.hasPw, symbol: demo.symbol }),
  pollNow: () => poll(),
  async run(on) {
    if (N) return command('/api/run', { on: !!on }, !!on);
    demo.run = !!on; return { ok: true, error: null };
  },
  async kill() {
    if (N) return command('/api/kill', {}, false);
    demo.run = false; demo.pos = []; return { ok: true, error: null };
  },
  async analytics() {
    if (!N) return { ok: true, demo: true, totals: { trades: demo.trades, wins: demo.wins, losses: demo.losses, breakeven: demo.breakeven, winRate: demo.trades ? demo.wins / demo.trades * 100 : 0, netPnl: +demo.pnl.toFixed(2), opens: demo.pos.length }, series: demo.series.map(row => ({ ...row })), scope: 'Demo preview only — simulated data, not live trades' };
    if (!linkOk()) return { ok: false, error: LINK_TEXT[C.link] || 'Server not connected' };
    const session = generation, r = await req('GET', '/api/analytics');
    if (r.stale || session !== generation) return staleResult();
    const data = result(r);
    const totals = ['trades', 'wins', 'losses', 'breakeven', 'winRate', 'netPnl', 'opens'];
    const fields = ['trades', 'wins', 'losses', 'breakeven', 'winRate', 'cumulativeWinRate'];
    if (data.ok && (!data.totals || !totals.every(k => Number.isFinite(data.totals[k])) || !Array.isArray(data.series) || !data.series.every(row => row && typeof row.day === 'string' && fields.every(k => Number.isFinite(row[k]))) || typeof data.scope !== 'string')) {
      data.ok = false; data.error = 'The server returned invalid analytics data.';
    }
    if (!data.ok) { B.onError(data.error); return { ok: false, error: data.error }; }
    return { ok: true, totals: data.totals, series: data.series, scope: data.scope };
  },
  async saveLogin(login, server, password, symbol) {
    if (!linkOk()) return false;
    if (!N) { demo.login = login; demo.server = server; demo.symbol = symbol; if (password) demo.hasPw = true; return true; }
    const session = generation, r = await req('POST', '/api/login', { login, server, password, symbol });
    if (r.stale || session !== generation) return false;
    const data = result(r);
    if (!data.ok) { B.onError(data.error); poll(); return false; }
    const pending = data.verified !== true && data.idleStarting === true;
    if (!pending && (data.verified !== true || data.conn !== true)) {
      const message = 'Your login was saved but MT5 could not sign in. Check the login, password and server name.';
      B.onError(message); poll(); return false;
    }
    C.link = 'ok';
    C.status = { ...C.status, run: false, starting: false, idleStarting: pending, conn: !pending, mt5Up: true, err: '', info: data.info || { login, server, symbol, hasPw: true } };
    statusRevision++;
    poll(); return pending ? 'pending' : true;
  },
  async clearLogin() { if (!linkOk()) return; if (N) { const session = generation, r = await req('POST', '/api/login', { clear: true }); if (!r.stale && session === generation) poll(); } else { demo.login = ''; demo.server = ''; demo.hasPw = false; } },
  async launch() {
    if (!N) return { ok: false, error: 'Preview only. Install the Android app.' };
    if (!linkOk()) return { ok: false, error: LINK_TEXT[C.link] };
    const session = generation, r = await req('POST', '/api/launch', {});
    return r.stale || session !== generation ? staleResult() : result(r);
  },
  getCfg: (k, d) => (N ? (C.status.cfg && C.status.cfg[k] !== undefined ? C.status.cfg[k] : d) : (demo.cfg[k] ?? d)),
  async setCfg(k, v) {
    if (!linkOk()) return;
    if (!N) { demo.cfg[k] = v; return; }
    const session = generation, r = await req('POST', '/api/cfg', { key: k, value: Number(v) });
    if (!r.stale && session === generation && result(r).ok && C.status.cfg) C.status.cfg[k] = Number(v);
  },
  // ---- one code, like K7M-4QX-9TD ----
  user: () => (N ? (C.vps.user || '') : 'ABC-123-XYZ'),
  async connect(code) {
    if (!N) return { ok: true };
    if (!N.saveCode(T, code)) return { ok: false, error: 'A code looks like K7M-4QX-9TD (9 letters and numbers)' };
    resetSession();
    const session = generation;
    N.saveVps(T, HOST, '');
    const r = await req('GET', '/api/me');
    if (r.stale || session !== generation) return staleResult();
    if (r.status === 200 && parse(r.text, {})?.ok === true) {
      C.bad = 0; startNotifications(); await poll();
      return session === generation ? { ok: true } : staleResult();
    }
    // Do not erase a correctly persisted identity just because the VPS is temporarily offline,
    // rate-limiting, or has a transient auth failure. Only the explicit Disconnect action clears it.
    C.vps = parse(N.vpsInfo(T), emptyVps()) || emptyVps();
    C.status = {}; C.feed = [];
    if (r.status === 401) {
      C.link = 'badcode';
      return { ok: false, error: 'That code was not accepted. It is still saved; check the code/server configuration or Disconnect to enter another.' };
    }
    if (r.status === 429) { C.link = 'locked'; return { ok: false, error: 'Too many wrong codes. Try again in 10 minutes. Your code is still saved.' }; }
    C.link = 'offline'; C.why = reason(r);
    return { ok: false, error: reason(r) + '. Your code is still saved.' };
  },
  signOut() { if (N) N.clearUser(T); resetSession(); },
  async deleteAccount() {
    if (!N) { resetSession(); return { ok: true }; }
    const session = generation, r = await req('POST', '/api/account/delete', {});
    if (r.stale || session !== generation) return staleResult();
    if (r.status === 200 && parse(r.text, {})?.ok !== false) { N.clearUser(T); resetSession(); return { ok: true }; }
    return { ok: false, error: 'Could not delete. Try again.' };
  },
};
