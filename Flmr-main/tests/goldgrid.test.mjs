import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analytics, requiredUrls, provisionTerminal, mergedUrls, loadDeals, feedFromDeal, sha256 } from '../vps/goldgrid.js';
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const t0 = Date.parse('2026-12-01T10:00:00Z');
const row = (id, entry, volume, profit = 0, extra = {}) => ({ ticket: String(id), pos: 'p1', login: '100', server: 'Demo', symbol: 'XAUUSD', time: t0 + id * 1000, expert: true, entry, type: entry === 0 ? 0 : 1, volume, price: 2000, profit, commission: 0, swap: 0, fee: 0, ...extra });

test('allow-list covers all ten HTTP and HTTPS addresses and preserves existing URLs', () => {
  const buf = Buffer.from('[Experts]\nWebRequestUrl=https://license.example;https://127.0.1.1\n[Other]\nKey=1\n');
  const urls = mergedUrls(buf).split(';');
  assert.equal(requiredUrls().length, 24);
  for (let i = 1; i <= 10; i++) for (const protocol of ['http', 'https']) assert.ok(urls.includes(`${protocol}://127.0.1.${i}`));
  assert.ok(urls.includes('https://license.example')); assert.equal(new Set(urls).size, urls.length);
});
test('provision copies exact EX5, removes old EA and keeps trading disabled and UTF16', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goldgrid-install-'));
  try {
    fs.mkdirSync(path.join(dir, 'config'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'MQL5', 'Experts'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'MQL5', 'Experts', 'KanairyEA.ex5'), 'legacy');
    fs.writeFileSync(path.join(dir, 'config', 'common.ini'), Buffer.concat([Buffer.from([255, 254]), Buffer.from('[Experts]\r\nEnabled=1\r\nWebRequestUrl=https://license.example\r\n', 'utf16le')]));
    provisionTerminal(dir, path.join(root, 'mt5'));
    const bundled = fs.readFileSync(path.join(root, 'mt5', 'GoldGridscalpingMT5.ex5'));
    assert.equal(sha256(fs.readFileSync(path.join(dir, 'MQL5', 'Experts', 'GoldGridscalpingMT5.ex5'))), sha256(bundled));
    assert.ok(!fs.existsSync(path.join(dir, 'MQL5', 'Experts', 'KanairyEA.ex5')));
    const conf = fs.readFileSync(path.join(dir, 'config', 'common.ini'));
    assert.equal(conf[0], 255); const text = conf.toString('utf16le');
    assert.match(text, /Enabled=0/); assert.match(text, /AllowLiveTrading=0/); assert.match(text, /AllowDllImport=0/); assert.match(text, /https:\/\/license.example/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
test('empty analytics does not invent a win rate or trades', () => {
  assert.deepEqual(analytics([]).totals, { trades: 0, wins: 0, losses: 0, breakeven: 0, winRate: 0, netPnl: 0, opens: 0 });
});
test('partial closes count once only after position fully closes, including entry fees', () => {
  const deals = [row(1, 0, 0.2, 0, { commission: -2 }), row(2, 1, 0.1, 8, { commission: -1 }), row(3, 1, 0.1, -3, { commission: -1 })];
  assert.equal(analytics(deals.slice(0, 2)).totals.trades, 0);
  const a = analytics(deals); assert.equal(a.totals.trades, 1); assert.equal(a.totals.wins, 1); assert.equal(a.totals.netPnl, 1); assert.equal(a.totals.winRate, 100);
});
test('manual trades and orphan historical exits do not inflate completed bot positions', () => {
  const a = analytics([row(1, 1, 1, 100), row(2, 0, 1, 0, { pos: 'manual', expert: false }), row(3, 1, 1, 100, { pos: 'manual', expert: false })]);
  assert.equal(a.totals.trades, 0); assert.equal(a.totals.netPnl, 0);
});
test('wins, losses, breakeven and UTC daily charts have honest denominators', () => {
  const a = analytics([row(1, 0, 1), row(2, 1, 1, 10), row(3, 0, 1, 0, { pos: 'p2' }), row(4, 1, 1, -5, { pos: 'p2' }), row(5, 0, 1, 0, { pos: 'p3' }), row(6, 1, 1, 0, { pos: 'p3', time: t0 + 86400000 })]);
  assert.equal(a.totals.trades, 3); assert.equal(a.totals.wins, 1); assert.equal(a.totals.losses, 1); assert.equal(a.totals.breakeven, 1); assert.equal(a.totals.winRate, 33.33);
  assert.equal(a.series[0].winRate, 50); assert.equal(a.series[1].cumulativeWinRate, 33.33);
});
test('netting reversal splits old/new cycles and charges execution fees proportionately', () => {
  const a = analytics([row(1, 0, 1, 0, { commission: -1 }), row(2, 2, 2, 12, { commission: -2 }), row(3, 1, 1, -2, { commission: -1 })]);
  assert.equal(a.totals.trades, 2); assert.equal(a.totals.wins, 1); assert.equal(a.totals.losses, 1); assert.equal(a.totals.netPnl, 6);
});
test('duplicate tickets and truncated journal lines do not duplicate trades', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goldgrid-journal-'));
  try {
    const file = path.join(dir, 'deals.jsonl'), a = row(1, 0, 1);
    fs.writeFileSync(file, JSON.stringify(a) + '\n' + JSON.stringify(a) + '\n{"incomplete":');
    assert.equal(loadDeals(file).length, 1);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
test('exit feed describes the position direction, not opposite closing execution side', () => {
  const f = feedFromDeal(row(1, 1, 0.1, -2, { type: 1 }));
  assert.equal(f.side, 'buy'); assert.match(f.text, /^BUY XAUUSD closed/);
});
