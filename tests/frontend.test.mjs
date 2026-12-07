// Run: node --experimental-vm-modules --test tests/frontend.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

const file = new URL('../app/src/main/assets/web/js/lux/native.js', import.meta.url);
const source = await readFile(file, 'utf8');
const flush = () => new Promise(resolve => setImmediate(resolve));
const plain = value => JSON.parse(JSON.stringify(value));
const status = (extra = {}) => ({ run: false, starting: false, conn: true, tf: 'M5', info: { login: '111', hasPw: true }, ...extra });
const analytics = () => ({ ok: true, totals: { trades: 3, wins: 1, losses: 1, breakeven: 1, winRate: 33.33, netPnl: -2.5, opens: 4 }, series: [{ day: '2026-12-01', trades: 3, wins: 1, losses: 1, breakeven: 1, winRate: 33.33, cumulativeWinRate: 33.33 }], scope: 'GoldGrid completed positions, UTC' });

async function bridge(native = true) {
  const requests = [], errors = [], notifications = [], timeouts = new Map();
  let timer = 0, user = 'AAA-111-AAA';
  const Android = {
    token: () => 'token',
    vpsInfo: () => JSON.stringify({ url: 'http://test', hasKey: !!user, user }),
    saveVps() {},
    saveCode(_token, code) { if (code === 'invalid') return false; user = code; return true; },
    clearUser() { user = ''; },
    notifications(...args) { notifications.push(args); },
    vps(token, id, method, path, body) { requests.push({ token, id, method, path, body: body ? JSON.parse(body) : null, user, replied: false }); },
  };
  const window = native ? { Android } : {};
  const context = vm.createContext({ window, console, setTimeout(fn) { const id = ++timer; timeouts.set(id, fn); return id; }, clearTimeout(id) { timeouts.delete(id); }, setInterval() { return ++timer; } });
  const host = new vm.SourceTextModule("export const HOST = 'http://test';", { context });
  const module = new vm.SourceTextModule(source, { context });
  await module.link(() => host);
  await module.evaluate();
  const B = module.namespace.B;
  B.onError = message => errors.push(message);
  const reply = async (path, data, http = 200) => {
    const request = requests.find(r => r.path === path && !r.replied);
    assert.ok(request, `Expected pending request ${path}`);
    request.replied = true;
    window.__vpsCb(request.id, http, typeof data === 'string' ? data : JSON.stringify(data));
    await flush();
    return request;
  };
  const ready = async (st = status(), feed = []) => { await reply('/api/status', st); await reply('/api/feed', feed); };
  return { B, Android, window, requests, errors, notifications, timeouts, reply, ready };
}

test('run rejection on HTTP 200 is an error, not an optimistic state change', async () => {
  const h = await bridge(); await h.ready();
  const pending = h.B.run(true);
  assert.equal(h.B.status().run, false);
  await h.reply('/api/run', { ok: false, error: 'MT5 account mismatch' });
  assert.deepEqual(plain(await pending), { ok: false, error: 'MT5 account mismatch' });
  assert.equal(h.B.status().run, false);
  assert.deepEqual(h.errors, ['MT5 account mismatch']);
});

test('broker login reports success only after the VPS verifies the saved MT5 account', async () => {
  const h = await bridge(); await h.ready(status({ conn: false }));
  const pending = h.B.saveLogin('222', 'Broker-Demo', 'secret', 'XAUUSD');
  const request = await h.reply('/api/login', { ok: true, verified: true, conn: true, info: { login: '222', server: 'Broker-Demo', symbol: 'XAUUSD', hasPw: true } });
  assert.equal(request.body.login, '222'); assert.equal(request.body.password, 'secret');
  assert.equal(await pending, true);
  assert.equal(h.B.status().conn, true);
  assert.equal(h.B.info().login, '222');
  assert.equal(h.errors.length, 0);
});

test('saved credentials without MT5 verification are not presented as ready', async () => {
  const h = await bridge(); await h.ready(status({ conn: false, info: { login: '', hasPw: false } }));
  const pending = h.B.saveLogin('222', 'Broker-Demo', 'secret', 'XAUUSD');
  await h.reply('/api/login', { ok: true, verified: false, conn: false });
  assert.equal(await pending, false);
  assert.equal(h.B.status().conn, false);
  assert.match(h.errors[0], /could not sign in/);
});

test('a login still signing in is accepted as pending, not an error', async () => {
  const h = await bridge(); await h.ready(status({ conn: false, info: { login: '', hasPw: false } }));
  const pending = h.B.saveLogin('222', 'Broker-Demo', 'secret', 'XAUUSD');
  await h.reply('/api/login', { ok: true, verified: false, conn: false, idleStarting: true });
  assert.equal(await pending, 'pending');
  assert.deepEqual(h.errors, []);
});

test('run keeps server starting distinct from actual running and allows cancel', async () => {
  const h = await bridge(); await h.ready();
  const pending = h.B.run(true);
  await h.reply('/api/run', { ok: true, run: false, starting: true });
  assert.equal((await pending).ok, true);
  assert.equal(h.B.status().run, false);
  assert.equal(h.B.status().starting, true);
  const stop = h.B.run(false);
  await h.reply('/api/run', { ok: true, run: false, starting: false });
  assert.equal((await stop).ok, true);
  assert.equal(h.B.status().starting, false);
});

test('acknowledgement with no state never guesses that the bot is running', async () => {
  const h = await bridge(); await h.ready();
  const pending = h.B.run(true); await h.reply('/api/run', { ok: true });
  assert.equal((await pending).ok, true);
  assert.equal(h.B.status().run, false);
});

test('kill failure retains running state and reports the backend error', async () => {
  const h = await bridge(); await h.ready(status({ run: true }));
  const pending = h.B.kill();
  await h.reply('/api/kill', { ok: false, error: 'Could not close positions' }, 503);
  assert.equal((await pending).ok, false);
  assert.equal(h.B.status().run, true);
  assert.deepEqual(h.errors, ['Could not close positions']);
});

test('successful kill updates cache only after acknowledgement', async () => {
  const h = await bridge(); await h.ready(status({ run: true, starting: true }));
  const pending = h.B.kill(); assert.equal(h.B.status().run, true);
  await h.reply('/api/kill', { ok: true, run: false, starting: false });
  assert.equal((await pending).ok, true);
  assert.equal(h.B.status().run, false); assert.equal(h.B.status().starting, false);
});

test('malformed, non-2xx and timeout action responses never report success', async () => {
  for (const [http, body] of [[200, 'not json'], [403, { ok: true }], [200, {}]]) {
    const h = await bridge(); await h.ready();
    const pending = h.B.run(true); await h.reply('/api/run', body, http);
    assert.equal((await pending).ok, false); assert.equal(h.errors.length, 1);
  }
  const h = await bridge(); await h.ready();
  const pending = h.B.run(true); for (const timeout of h.timeouts.values()) timeout();
  assert.equal((await pending).ok, false); assert.match(h.errors[0], /No answer/);
});

test('analytics uses only GET /api/analytics, preserving real numbers including breakeven', async () => {
  const h = await bridge(); await h.ready();
  const pending = h.B.analytics();
  const request = await h.reply('/api/analytics', analytics());
  assert.equal(request.method, 'GET'); assert.equal(request.body, null);
  assert.deepEqual(plain(await pending), analytics());
  assert.equal(h.requests.some(r => r.path.startsWith('/api/events')), false);
});

test('analytics reports backend rejection, malformed payload and network failure', async () => {
  for (const [http, data] of [[503, { ok: false, error: 'History unavailable' }], [200, { ok: true, totals: {}, series: [] }], [0, 'timeout']]) {
    const h = await bridge(); await h.ready();
    const pending = h.B.analytics(); await h.reply('/api/analytics', data, http);
    assert.equal((await pending).ok, false); assert.equal(h.errors.length, 1);
  }
});

test('sign out immediately clears feed, account, status, vps and outstanding actions', async () => {
  const h = await bridge(); await h.ready(status({ run: true }), [{ text: 'Private trade' }]);
  const pending = h.B.kill(), old = h.requests.at(-1), session = h.B.session();
  h.B.signOut();
  assert.ok(h.B.session() > session);
  assert.deepEqual(plain(h.B.feed()), []); assert.deepEqual(plain(h.B.info()), {});
  assert.equal(h.B.user(), ''); assert.equal(h.B.vps().hasKey, false);
  assert.equal(h.B.status().run, false); assert.equal(h.B.link(), 'unconfigured');
  assert.equal((await pending).ok, false);
  h.window.__vpsCb(old.id, 200, JSON.stringify({ ok: true, run: true }));
  assert.equal(h.B.status().run, false); assert.deepEqual(h.errors, []);
});

test('late status, feed and analytics callbacks cannot cross account boundaries', async () => {
  for (const kind of ['status', 'feed', 'analytics']) {
    const h = await bridge();
    if (kind !== 'status') await h.reply('/api/status', status());
    if (kind === 'analytics') await h.reply('/api/feed', []);
    const pending = kind === 'analytics' ? h.B.analytics() : null;
    const old = h.requests.at(-1);
    h.B.signOut();
    old.replied = true; // Retain its callback id, but do not consume it as a new-account mock reply.
    const connection = h.B.connect('BBB-222-BBB');
    await h.reply('/api/me', { ok: true });
    await h.ready(status({ info: { login: '222', hasPw: true } }), [{ text: 'New account trade' }]);
    assert.equal((await connection).ok, true);
    h.window.__vpsCb(old.id, 200, JSON.stringify(kind === 'status' ? status({ run: true, info: { login: '111' } }) : kind === 'feed' ? [{ text: 'Old account trade' }] : analytics()));
    await flush();
    if (pending) assert.equal((await pending).ok, false);
    assert.equal(h.B.info().login, '222');
    assert.equal(h.B.status().run, false);
    assert.deepEqual(plain(h.B.feed()), [{ text: 'New account trade' }]);
  }
});

test('a stale failed connect cannot sign out a newer successful account', async () => {
  const h = await bridge(); await h.ready();
  const first = h.B.connect('BBB-222-BBB'); const old = h.requests.at(-1);
  const second = h.B.connect('CCC-333-CCC');
  h.window.__vpsCb(old.id, 401, '{}'); old.replied = true;
  await h.reply('/api/me', { ok: true }); await h.ready(status(), []);
  assert.equal((await first).ok, false); assert.equal((await second).ok, true);
  assert.equal(h.B.user(), 'CCC-333-CCC');
});

test('saved code is visible immediately on cold start before the first VPS poll', async () => {
  const h = await bridge();
  assert.equal(h.B.user(), 'AAA-111-AAA');
  assert.equal(h.B.vps().hasKey, true);
});

test('failed validation preserves the entered code for retry instead of silently signing out', async () => {
  for (const http of [0, 401, 429]) {
    const h = await bridge();
    const pending = h.B.connect('BBB-222-BBB');
    await h.reply('/api/me', { ok: false, error: 'unavailable' }, http);
    const result = await pending;
    assert.equal(result.ok, false);
    assert.equal(h.B.user(), 'BBB-222-BBB');
    assert.equal(h.Android.vpsInfo('token').includes('BBB-222-BBB'), true);
  }
});

test('older poll response cannot overwrite an acknowledged run state', async () => {
  const h = await bridge(); await h.ready();
  const polling = h.B.pollNow();
  const action = h.B.run(true); await h.reply('/api/run', { ok: true, run: true, starting: false });
  assert.equal((await action).ok, true);
  await h.reply('/api/status', status({ run: false })); await polling;
  assert.equal(h.B.status().run, true);
});

test('notifications enabled once for authenticated session; UI never owns event cursor', async () => {
  const h = await bridge(); await h.ready();
  assert.deepEqual(h.notifications, [['token', true]]);
  const poll = h.B.pollNow(); await h.reply('/api/status', status()); await poll;
  assert.equal(h.notifications.length, 1);
  assert.equal(h.requests.some(r => r.path.startsWith('/api/events')), false);
});

test('preview data is explicitly demo and includes no fabricated history before simulation', async () => {
  const h = await bridge(false);
  assert.equal(h.B.status().demo, true); assert.equal(h.B.status().tf, 'M5');
  const data = await h.B.analytics();
  assert.equal(data.demo, true); assert.match(data.scope, /Demo preview/);
  assert.equal(data.totals.trades, 0); assert.deepEqual(plain(data.series), []);
  assert.equal(h.requests.length, 0);
});

test('close-all acknowledgement preserves closing state until backend completion', async () => {
  const h = await bridge(); await h.ready(status({ run: true }));
  const pending = h.B.kill();
  await h.reply('/api/kill', { ok: true, run: false, starting: false, closing: true });
  assert.equal((await pending).ok, true);
  assert.equal(h.B.status().run, false);
  assert.equal(h.B.status().closing, true);
});

test('one lost answer keeps the link up; three in a row show the server reason', async () => {
  const h = await bridge(); await h.ready();
  assert.equal(h.B.link(), 'ok');
  for (let n = 1; n <= 3; n++) {
    const polling = h.B.pollNow(); await Promise.resolve();
    await h.reply('/api/status', { ok: false, error: 'Your engine is starting. Try again in a few seconds.' }, 503); await polling;
    assert.equal(h.B.link(), n < 3 ? 'ok' : 'offline');
  }
  assert.match(h.B.why(), /engine is starting/);
  const recover = h.B.pollNow(); await Promise.resolve(); await h.reply('/api/status', status()); await recover;
  assert.equal(h.B.link(), 'ok'); assert.equal(h.B.why(), '');
});
