import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { patchSection } from './mt5ini.js';

export const EA_NAME = 'GoldGridscalpingMT5';
export const TIMEFRAME = 'M5';
export const sha256 = data => crypto.createHash('sha256').update(data).digest('hex');
export function readJson(file, fallback = null) {
  for (const p of [file, file + '.bak']) {
    try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { /* use backup */ }
  }
  return fallback;
}
export function atomicJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
  if (fs.existsSync(file)) fs.copyFileSync(file, file + '.bak');
  fs.renameSync(tmp, file);
}
export function requiredUrls() {
  const hosts = ['127.0.0.1', 'localhost', ...Array.from({ length: 64 }, (_, i) => `127.0.1.${i + 1}`)];
  return hosts.flatMap(host => [`https://${host}`, `http://${host}`]);
}
export function iniText(buf) {
  const u16 = buf[0] === 0xff && buf[1] === 0xfe;
  return buf.toString(u16 ? 'utf16le' : 'utf8').replace(/^\uFEFF/, '');
}
export function mergedUrls(buf = Buffer.alloc(0)) {
  const text = iniText(buf), section = /\[Experts\]([^]*?)(?=\n\s*\[|$)/i.exec(text)?.[1] || '';
  const old = /^\s*WebRequestUrl\s*=(.*)$/im.exec(section)?.[1] || '';
  return [...new Set([...old.trim().split(';').filter(Boolean), ...requiredUrls()])].join(';');
}
// Called only while this private terminal is stopped. Preserve encoding and existing URLs.
export function provisionTerminal(dataDir, bundleDir) {
  if (!dataDir) throw new Error('Private MT5 data directory is not configured.');
  const source = path.join(bundleDir, EA_NAME + '.ex5');
  if (!fs.existsSync(source)) throw new Error(`${EA_NAME}.ex5 is missing from mt5. Restore the supplied file.`);
  const bytes = fs.readFileSync(source);
  if (bytes.length < 1024) throw new Error('The bundled EA file is incomplete.');
  const dir = path.join(dataDir, 'MQL5', 'Experts');
  fs.mkdirSync(dir, { recursive: true });
  const dest = path.join(dir, EA_NAME + '.ex5');
  if (!fs.existsSync(dest) || sha256(fs.readFileSync(dest)) !== sha256(bytes)) fs.copyFileSync(source, dest);
  // Remove the old trading engine from this managed terminal, never the shared MT5 installation.
  for (const name of ['KanairyEA.ex5', 'KanairyEA.mq5']) {
    try { fs.unlinkSync(path.join(dir, name)); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  }
  const common = path.join(dataDir, 'config', 'common.ini');
  fs.mkdirSync(path.dirname(common), { recursive: true });
  const old = fs.existsSync(common) ? fs.readFileSync(common) : Buffer.alloc(0);
  fs.writeFileSync(common, patchSection(old, 'Experts', {
    Enabled: 0, AllowLiveTrading: 0, AllowDllImport: 0,
    Account: 1, Profile: 1, WebRequest: 1, WebRequestUrl: mergedUrls(old),
  }));
  return { name: EA_NAME, sha256: sha256(bytes), urls: mergedUrls(old) };
}
export function loadDeals(file) {
  try {
    const seen = new Set();
    return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).flatMap(line => {
      let d; try { d = JSON.parse(line); } catch { return []; }
      const key = `${d.login}:${d.server}:${d.ticket}`;
      if (!d.ticket || seen.has(key) || !Number.isFinite(Number(d.time))) return [];
      seen.add(key); return [d];
    }).sort((a, b) => Number(a.time) - Number(b.time) || String(a.ticket).localeCompare(String(b.ticket), undefined, { numeric: true }));
  } catch { return []; }
}
const zero = () => ({ trades: 0, wins: 0, losses: 0, breakeven: 0, winRate: 0, netPnl: 0, opens: 0 });
const money = d => ['profit', 'commission', 'swap', 'fee'].reduce((n, k) => n + (Number(d[k]) || 0), 0);
const dayOf = t => new Date(Number(t)).toISOString().slice(0, 10);
// Count completed position cycles, not individual close-deal fragments. Entry costs and partial exits included.
export function analytics(deals) {
  const positions = new Map(), completed = [], daily = new Map();
  let opens = 0;
  for (const d of deals) {
    if (d.expert !== true) continue;
    const key = `${d.login}:${d.server}:${d.pos}`, entry = Number(d.entry), vol = Number(d.volume) || 0;
    if (!(vol > 0)) continue;
    let p = positions.get(key);
    if (entry === 0) {
      if (!p) { p = { volume: 0, net: 0, time: Number(d.time) }; positions.set(key, p); opens++; }
      p.volume += vol; p.net += money(d);
    } else if (entry === 1 || entry === 3) {
      // A close without a visible opening (outside retained history) is excluded from position win rate.
      if (!p) continue;
      p.volume -= vol; p.net += money(d);
      if (p.volume < 1e-8) { completed.push({ time: Number(d.time), net: p.net }); positions.delete(key); }
    } else if (entry === 2) {
      // Netting reversal: realized profit belongs to the old cycle; split execution fees by volume.
      if (!p || vol < p.volume - 1e-8) continue;
      const oldVolume = p.volume, remaining = Math.max(0, vol - oldVolume);
      const costs = (Number(d.commission) || 0) + (Number(d.fee) || 0);
      const share = oldVolume / vol;
      p.net += (Number(d.profit) || 0) + (Number(d.swap) || 0) + costs * share;
      completed.push({ time: Number(d.time), net: p.net }); positions.delete(key);
      if (remaining > 1e-8) { positions.set(key, { volume: remaining, net: costs * (1 - share), time: Number(d.time) }); opens++; }
    }
  }
  const totals = zero(); totals.opens = opens;
  for (const c of completed) {
    const day = dayOf(c.time), row = daily.get(day) || { day, ...zero() };
    for (const o of [row, totals]) {
      o.trades++; o.netPnl += c.net;
      if (c.net > 0.005) o.wins++; else if (c.net < -0.005) o.losses++; else o.breakeven++;
      o.winRate = o.trades ? o.wins / o.trades * 100 : 0;
    }
    daily.set(day, row);
  }
  let ct = 0, cw = 0;
  const series = [...daily.values()].map(d => {
    ct += d.trades; cw += d.wins;
    return { ...d, netPnl: +d.netPnl.toFixed(2), winRate: +d.winRate.toFixed(2), cumulativeWinRate: +(cw / ct * 100).toFixed(2) };
  });
  return { ok: true, totals: { ...totals, netPnl: +totals.netPnl.toFixed(2), winRate: +totals.winRate.toFixed(2) }, series,
    scope: 'GoldGrid-attributed completed position cycles; net of commission, swap and fees. UTC days. Incomplete history excluded.',
    since: deals.length ? dayOf(deals[0].time) : null };
}
export function feedFromDeal(d) {
  const entry = Number(d.entry), open = entry === 0 || entry === 2;
  // Closing deals have the opposite execution side to the position they close.
  const side = (open ? Number(d.type) === 0 : Number(d.type) !== 0) ? 'buy' : 'sell';
  return { t: Number(d.time), k: open ? 'open' : 'close', text: `${side.toUpperCase()} ${d.symbol} ${open ? 'opened' : 'closed'}`,
    side, lots: Number(d.volume), price: Number(d.price), profit: +money(d).toFixed(2), deal: String(d.ticket) };
}
