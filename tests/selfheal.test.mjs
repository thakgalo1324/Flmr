// Unit tests for the pieces that make the server sign in by itself: journal reader, start lock, diagnosis.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseJournal, readSince, markJournal, readJournal, reasonKind } from '../vps/mt5log.js';
import { acquireStartLock, withStartLock, clearStaleStartLock } from '../vps/startlock.js';
import { classify, retryDelay, phaseText, KINDS, FINAL_KINDS } from '../vps/diagnose.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const tmp = prefix => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const utf16 = text => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);
const line = (code, source, message) => `${code}\t0\t10:21:12.541\t${source}\t${message}\r\n`;

test('journal: broker accepted the login', () => {
  const j = parseJournal(
    line('KP', 'Terminal', 'MetaTrader 5 x64 build 5833 started for JustMarkets Ltd.') +
    line('QL', 'Terminal', 'Windows Server 2025 build 26100, 2 x Intel Xeon, AVX2, 1 / 3 Gb memory, 40 / 80 Gb disk') +
    line('IJ', 'Network', "'123456': authorized on JustMarkets-Demo through Access Point Frankfurt (ping: 45.12 ms)"), '123456');
  assert.equal(j.started, true); assert.equal(j.build, 5833);
  assert.deepEqual(j.authorized, { server: 'JustMarkets-Demo' }); assert.equal(j.failed, null);
  assert.deepEqual(j.memory, { freeMB: 1024, totalMB: 3072 });
});

test('journal: broker refused, and a later success wins', () => {
  const refused = parseJournal(line('CK', 'Network', "'123456': authorization on JustMarkets-Demo failed (Invalid account)"), '123456');
  assert.equal(refused.authorized, null); assert.equal(refused.failed.kind, 'rejected'); assert.equal(refused.failed.reason, 'Invalid account');
  const both = parseJournal(line('CK', 'Network', "'123456': authorization on X failed (No connection)") + line('IJ', 'Network', "'123456': authorized on X through Y"), '123456');
  assert.ok(both.authorized); assert.equal(both.failed, null);
  const flipped = parseJournal(line('IJ', 'Network', "'123456': authorized on X through Y") + line('CK', 'Network', "'123456': authorization on X failed (Account disabled)"), '123456');
  assert.equal(flipped.authorized, null); assert.equal(flipped.failed.kind, 'rejected');
});

test('journal: "no connection to <server>" is a temporary network problem, real MT5 wording', () => {
  const j = parseJournal(line('RE', 'Network', "'00000000': no connection to AdmiralUK-MT5") + line('RE', 'Network', "'00000000': scanning network for access points"), '00000000');
  assert.equal(j.failed.kind, 'noconnection'); assert.equal(j.failed.server, 'AdmiralUK-MT5'); assert.equal(j.authorized, null);
  const real = parseJournal(line('NN', 'Network', "'123456': authorized on JustMarkets-Demo through Netherlands (ping: 40.89 ms, build 4620)"), '123456');
  assert.deepEqual(real.authorized, { server: 'JustMarkets-Demo' });
  assert.equal(parseJournal(line('NN', 'Network', "'123456': no connection to X") + line('NN', 'Network', "'123456': authorized on X through Y"), '123456').failed, null, 'a later success wins');
});

test('journal: other account numbers are ignored; reasons are classified', () => {
  assert.equal(parseJournal(line('CK', 'Network', "'999': authorization on X failed (Invalid account)"), '123456').failed, null);
  assert.equal(reasonKind('Invalid account'), 'rejected');
  assert.equal(reasonKind('Account disabled'), 'rejected');
  assert.equal(reasonKind('No connection'), 'noconnection');
  assert.equal(reasonKind('Server is busy'), 'noconnection');
  assert.equal(reasonKind('something new'), 'unknown');
  assert.equal(reasonKind(''), 'unknown');
});

test('journal: LiveUpdate hints', () => {
  const j = parseJournal(line('X', 'Terminal', 'LiveUpdate: failed to create copy of terminal64.exe'));
  assert.equal(j.liveUpdate, true); assert.equal(j.updateFailed, true);
  assert.equal(parseJournal(line('X', 'Terminal', 'hello')).liveUpdate, false);
});

test('journal file: UTF-16 with BOM, only lines written after the mark, newest file wins', () => {
  const dir = tmp('kj-'); const logs = path.join(dir, 'Logs'); fs.mkdirSync(logs);
  const first = path.join(logs, '20261210.log');
  fs.writeFileSync(first, utf16(line('IJ', 'Network', "'123456': authorized on OLD through Z")));
  const mark = markJournal(dir);
  assert.equal(mark.name, '20261210.log'); assert.ok(mark.size > 100);
  assert.equal(readJournal(dir, mark, '123456').authorized, null, 'old lines are not ours');
  fs.appendFileSync(first, Buffer.from(line('CK', 'Network', "'123456': authorization on NEW failed (Invalid account)"), 'utf16le'));
  const now = readJournal(dir, mark, '123456');
  assert.equal(now.failed.reason, 'Invalid account'); assert.equal(now.authorized, null);
  // a new day starts a new file: read it from the top
  fs.writeFileSync(path.join(logs, '20261211.log'), utf16(line('IJ', 'Network', "'123456': authorized on NEW through Z")));
  assert.deepEqual(readJournal(dir, mark, '123456').authorized, { server: 'NEW' });
});

test('journal file: odd tail offset, UTF-8 and missing folders do not crash', () => {
  const dir = tmp('kj-'); const logs = path.join(dir, 'Logs'); fs.mkdirSync(logs);
  const big = utf16(('x'.repeat(100) + '\r\n').repeat(4000) + line('IJ', 'Network', "'7': authorized on S through Z"));
  fs.writeFileSync(path.join(logs, '20261211.log'), big);
  assert.deepEqual(parseJournal(readSince(dir, { name: '', size: 0 }, 1001), '7').authorized, { server: 'S' }, 'tail starts on a character boundary');
  fs.writeFileSync(path.join(logs, '20261212.log'), line('IJ', 'Network', "'7': authorized on U8 through Z"));
  assert.deepEqual(readJournal(dir, { name: '', size: 0 }, '7').authorized, { server: 'U8' });
  assert.equal(readSince(tmp('nope-')), ''); assert.deepEqual(markJournal(tmp('nope-')), { name: '', size: 0 });
});

test('start lock: one at a time, released, stale and cancelled locks', async () => {
  const dir = tmp('kl-');
  const first = await acquireStartLock(dir, { name: 'a' });
  let order = [];
  const second = acquireStartLock(dir, { name: 'b', pollMs: 20, onWait: () => order.push('waiting') }).then(release => { order.push('got'); return release; });
  await new Promise(r => setTimeout(r, 120));
  assert.deepEqual(order, ['waiting'], 'second account waits its turn');
  first(); first(); // releasing twice is harmless
  const release = await second; assert.deepEqual(order, ['waiting', 'got']); release();
  assert.equal(fs.existsSync(path.join(dir, '.start.lock')), false);

  // a lock left behind by a process that no longer exists is taken over at once
  fs.writeFileSync(path.join(dir, '.start.lock'), JSON.stringify({ pid: 2 ** 22 + 12345, name: 'ghost', at: Date.now() }));
  const taken = await acquireStartLock(dir, { name: 'c', pollMs: 20, maxWaitMs: 2000 }); taken();
  // an old lock file (even with a live pid) is stale
  fs.writeFileSync(path.join(dir, '.start.lock'), JSON.stringify({ pid: process.pid, name: 'old', at: 0 }));
  const aged = new Date(Date.now() - 10 * 60 * 1000); fs.utimesSync(path.join(dir, '.start.lock'), aged, aged);
  (await acquireStartLock(dir, { name: 'd', pollMs: 20, maxWaitMs: 2000 }))();

  // waiting can be cancelled, and never lasts forever
  const holder = await acquireStartLock(dir, { name: 'e' });
  assert.equal(await acquireStartLock(dir, { name: 'f', pollMs: 20, isCancelled: () => true }), null);
  const started = Date.now();
  const late = await acquireStartLock(dir, { name: 'g', pollMs: 20, maxWaitMs: 150 });
  assert.equal(typeof late, 'function'); assert.ok(Date.now() - started >= 140);
  late(); holder();
  assert.equal(await withStartLock(dir, {}, async () => 'done'), 'done');
});

test('repair tool: removes only a lock nobody holds', async () => {
  const dir = tmp('kl-'); const file = path.join(dir, '.start.lock');
  assert.equal(clearStaleStartLock(dir), false, 'nothing to remove');
  fs.writeFileSync(file, JSON.stringify({ pid: 2 ** 22 + 777, name: 'ghost', at: Date.now() }));
  assert.equal(clearStaleStartLock(dir), true); assert.equal(fs.existsSync(file), false);
  const release = await acquireStartLock(dir, { name: 'alive' });
  assert.equal(clearStaleStartLock(dir), false, 'a running account keeps its lock'); assert.equal(fs.existsSync(file), true);
  release();
});

test('diagnosis: the most specific evidence wins', () => {
  const asked = args => classify(args).kind;
  assert.equal(asked({ journal: { failed: { kind: 'rejected', reason: 'Invalid account' } } }), 'rejected');
  assert.equal(asked({ journal: { failed: { kind: 'rejected' }, authorized: null }, monitorErr: 'IdentityError: initialize failed: (-10005, IPC timeout)' }), 'rejected');
  assert.equal(asked({ monitorErr: 'MetaTrader5 Python package unavailable' }), 'setup');
  assert.equal(asked({ monitorErr: 'Trade monitor unavailable: spawn python ENOENT. Install 64-bit Python and pip install -r requirements.txt on the VPS.' }), 'setup');
  assert.equal(asked({ monitorErr: 'IdentityError: MT5 account login/server mismatch' }), 'mismatch');
  assert.equal(asked({ journal: { authorized: { server: 'S' } }, monitorErr: 'IdentityError: initialize failed: (-10005, IPC timeout)' }), 'bridge');
  assert.equal(asked({ journal: { failed: { kind: 'noconnection' } } }), 'noconnection');
  assert.equal(asked({ journal: {}, freeMB: 120 }), 'lowmemory');
  assert.equal(asked({ journal: { memory: { freeMB: 90, totalMB: 2048 } }, freeMB: 900 }), 'lowmemory');
  assert.equal(asked({ journal: { liveUpdate: true }, freeMB: 900 }), 'updating');
  assert.equal(asked({ journal: {}, freeMB: 900, childAlive: false }), 'crashed');
  assert.equal(asked({ journal: {}, freeMB: 900, monitorErr: 'IdentityError: initialize failed: (-10005, IPC timeout)' }), 'slow');
  assert.equal(asked({}), 'slow');
  for (const kind of ['rejected', 'mismatch', 'setup']) assert.equal(classify({ journal: kind === 'rejected' ? { failed: { kind: 'rejected' } } : {}, monitorErr: kind === 'setup' ? 'package unavailable' : kind === 'mismatch' ? 'login/server mismatch' : '' }).definitive, true, kind);
  for (const kind of ['noconnection', 'bridge', 'lowmemory', 'updating', 'crashed', 'slow']) assert.equal(FINAL_KINDS.has(kind), false, kind);
});

test('retry waits grow, then stay at five minutes', () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 40].map(n => retryDelay(n)), [30000, 60000, 120000, 240000, 300000, 300000, 300000]);
  assert.equal(retryDelay(0), 30000);
});

test('every message the app can show survives the app error filter unchanged', async () => {
  const { friendly } = await import(pathToFileURL(path.join(ROOT, 'app/src/main/assets/web/js/lux/friendly.js')).href);
  for (const kind of KINDS) {
    const message = classify({ journal: kind === 'rejected' ? { failed: { kind: 'rejected' } } : kind === 'bridge' ? { authorized: {} } : kind === 'noconnection' ? { failed: { kind: 'noconnection' } } : kind === 'updating' ? { liveUpdate: true } : {}, monitorErr: kind === 'setup' ? 'package unavailable' : kind === 'mismatch' ? 'login/server mismatch' : '', freeMB: kind === 'lowmemory' ? 10 : 999, childAlive: kind !== 'crashed' }).message;
    assert.equal(friendly(message), message, kind);
  }
  for (const stage of ['start', 'signin', 'attach']) for (const attempt of [1, 3]) {
    const text = phaseText({ stage, attempt, attempts: 4 }); assert.equal(friendly(text), text, text);
  }
  assert.equal(friendly(phaseText({ waitingTurn: true })), phaseText({ waitingTurn: true }));
});
