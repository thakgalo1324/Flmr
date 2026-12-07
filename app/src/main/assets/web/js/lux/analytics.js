import { h, fmt, sgn } from './ui.js';
import { B } from './native.js';

const NS = 'http://www.w3.org/2000/svg';
const svg = (name, attrs = {}, text) => {
  const n = document.createElementNS(NS, name);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
  if (text !== undefined) n.textContent = text;
  return n;
};
const num = v => (Number.isFinite(Number(v)) ? Number(v) : 0);
let active = null;
export function closeAnalytics() {
  if (!active) return false;
  const { el } = active; active = null;
  el.classList.remove('on'); setTimeout(() => el.remove(), 450);
  return true;
}
B.onSessionChange(() => { if (active) { active.el.remove(); active = null; } });

// ---- maths: everything comes from the server's daily rows ----
export function summarize(rows) {
  let trades = 0, wins = 0, losses = 0, breakeven = 0, net = 0, equity = 0, peak = 0, drawdown = 0, gain = 0, loss = 0, streak = 0, best = 0;
  for (const r of rows) {
    trades += num(r.trades); wins += num(r.wins); losses += num(r.losses); breakeven += num(r.breakeven);
    const p = num(r.netPnl); net += p; equity += p; peak = Math.max(peak, equity); drawdown = Math.max(drawdown, peak - equity);
    if (p > 0) { gain += p; streak++; best = Math.max(best, streak); } else { loss -= Math.min(p, 0); streak = 0; }
  }
  const days = rows.map(r => num(r.netPnl));
  return { trades, wins, losses, breakeven, net, winRate: trades ? wins / trades * 100 : 0, drawdown, best, factor: loss ? gain / loss : null,
    perTrade: trades ? net / trades : 0, bestDay: days.length ? Math.max(...days) : 0, worstDay: days.length ? Math.min(...days) : 0,
    green: days.filter(v => v > 0).length, perDay: rows.length ? trades / rows.length : 0 };
}
export const advanced = (rows, totals) => { const s = summarize(rows); return { perTrade: totals.trades ? totals.netPnl / totals.trades : 0, best: s.bestDay, worst: s.worstDay, greenDays: s.green, drawdown: s.drawdown, factor: s.factor }; };

// Monotone cubic curve: smooth, and never overshoots above or below the real points.
function curve(pts) {
  if (pts.length < 2) return '';
  const n = pts.length, dx = [], m = [], t = new Array(n);
  for (let i = 0; i < n - 1; i++) { dx[i] = pts[i + 1][0] - pts[i][0]; m[i] = (pts[i + 1][1] - pts[i][1]) / dx[i]; }
  t[0] = m[0]; t[n - 1] = m[n - 2];
  for (let i = 1; i < n - 1; i++) t[i] = m[i - 1] * m[i] <= 0 ? 0 : (m[i - 1] + m[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (m[i] === 0) { t[i] = 0; t[i + 1] = 0; continue; }
    const a = t[i] / m[i], b = t[i + 1] / m[i], s = a * a + b * b;
    if (s > 9) { const k = 3 / Math.sqrt(s); t[i] = k * a * m[i]; t[i + 1] = k * b * m[i]; }
  }
  let d = `M${pts[0][0]},${pts[0][1]}`;
  for (let i = 0; i < n - 1; i++) d += `C${pts[i][0] + dx[i] / 3},${pts[i][1] + t[i] * dx[i] / 3} ${pts[i + 1][0] - dx[i] / 3},${pts[i + 1][1] - t[i + 1] * dx[i] / 3} ${pts[i + 1][0]},${pts[i + 1][1]}`;
  return d;
}

const W = 340, H = 170, L = 8, R = 8, T = 14, BT = 26;
const xs = (i, n) => (n === 1 ? W / 2 : L + (W - L - R) * i / (n - 1));

function equityChart(rows, pane) {
  let eq = 0; const vals = rows.map(r => (eq += num(r.netPnl)));
  const lo = Math.min(0, ...vals), hi = Math.max(0, ...vals), span = hi - lo || 1;
  const y = v => T + (H - T - BT) * (1 - (v - lo) / span);
  const pts = vals.map((v, i) => [xs(i, vals.length), y(v)]);
  const root = svg('svg', { class: 'ch', viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Cumulative profit and loss by day' });
  const id = 'g' + Math.random().toString(36).slice(2, 7);
  root.append(svg('title', {}, 'Cumulative profit and loss'), svg('desc', {}, rows.map((r, i) => `${r.day}: ${fmt(vals[i])}`).join('; ')));
  const defs = svg('defs'), grad = svg('linearGradient', { id, x1: 0, y1: 0, x2: 0, y2: 1 });
  grad.append(svg('stop', { offset: '0%', 'stop-color': 'currentColor', 'stop-opacity': '.35' }), svg('stop', { offset: '100%', 'stop-color': 'currentColor', 'stop-opacity': '0' }));
  defs.append(grad); root.append(defs);
  root.append(svg('line', { x1: L, x2: W - R, y1: y(0), y2: y(0), stroke: 'var(--line2)', 'stroke-dasharray': '3 4' }));
  if (pts.length > 1) {
    const d = curve(pts);
    root.append(svg('path', { d: `${d}L${pts.at(-1)[0]},${y(lo)}L${pts[0][0]},${y(lo)}Z`, fill: `url(#${id})`, class: 'fade' }),
      svg('path', { d, fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', pathLength: 1, class: 'draw' }));
  }
  const dot = svg('circle', { cx: pts.at(-1)[0], cy: pts.at(-1)[1], r: 4, fill: 'currentColor', class: 'fade' });
  const cross = svg('line', { y1: T, y2: H - BT, stroke: 'var(--ink3)', opacity: 0 });
  root.append(cross, dot);
  [0, rows.length - 1].filter((v, i, a) => a.indexOf(v) === i).forEach(i => root.append(svg('text', { x: xs(i, rows.length), y: H - 8, class: 'ax', 'text-anchor': i ? 'end' : 'start' }, rows[i].day.slice(5))));
  const tip = h('div', { class: 'tip' });
  pane.append(tip);
  const scrub = e => {
    const box = root.getBoundingClientRect(), px = (e.clientX - box.left) / box.width * W;
    const i = Math.max(0, Math.min(rows.length - 1, Math.round((px - L) / ((W - L - R) / Math.max(1, rows.length - 1)))));
    const [cx, cy] = pts[i];
    cross.setAttribute('x1', cx); cross.setAttribute('x2', cx); cross.setAttribute('opacity', 1);
    dot.setAttribute('cx', cx); dot.setAttribute('cy', cy);
    tip.textContent = `${rows[i].day}   ${sgn(num(rows[i].netPnl))} day · ${sgn(vals[i])} total`;
    tip.style.left = Math.max(70, Math.min(pane.clientWidth - 70, cx / W * box.width + (box.left - pane.getBoundingClientRect().left))) + 'px';
    tip.style.top = (cy / H * box.height + box.top - pane.getBoundingClientRect().top) + 'px'; tip.style.opacity = 1;
  };
  root.addEventListener('pointermove', scrub); root.addEventListener('pointerdown', scrub);
  root.addEventListener('pointerleave', () => { tip.style.opacity = 0; cross.setAttribute('opacity', 0); });
  return root;
}

function barChart(rows, key, label, signed) {
  const vals = rows.map(r => num(r[key])), hi = Math.max(0, ...vals), lo = signed ? Math.min(0, ...vals) : 0, span = hi - lo || 1;
  const y = v => T + (H - T - BT) * (1 - (v - lo) / span), bw = Math.max(1.5, Math.min(26, (W - L - R) / rows.length * .62));
  const root = svg('svg', { class: 'ch', viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': label });
  root.append(svg('title', {}, label), svg('desc', {}, rows.map((r, i) => `${r.day}: ${fmt(vals[i], signed ? 2 : 0)}`).join('; ')));
  root.append(svg('line', { x1: L, x2: W - R, y1: y(0), y2: y(0), stroke: 'var(--line2)' }));
  vals.forEach((v, i) => {
    const top = Math.min(y(v), y(0)), ht = Math.max(1.5, Math.abs(y(v) - y(0)));
    const bar = svg('rect', { x: xs(i, rows.length) - bw / 2, y: top, width: bw, height: ht, rx: Math.min(4, bw / 2), fill: v < 0 ? 'none' : 'currentColor', stroke: 'currentColor', 'stroke-width': v < 0 ? 1.5 : 0, opacity: .9,
      style: `transform-box:fill-box;transform-origin:${v < 0 ? 'top' : 'bottom'};animation:anrise .7s ${i * 25 + 150}ms cubic-bezier(.2,.8,.2,1) backwards;` });
    bar.append(svg('title', {}, `${rows[i].day}: ${signed ? sgn(v) : v}`)); root.append(bar);
  });
  [0, rows.length - 1].filter((v, i, a) => a.indexOf(v) === i).forEach(i => root.append(svg('text', { x: xs(i, rows.length), y: H - 8, class: 'ax', 'text-anchor': i ? 'end' : 'start' }, rows[i].day.slice(5))));
  return root;
}

function lineChart(rows) {
  const y = v => T + (H - T - BT) * (1 - v / 100), root = svg('svg', { class: 'ch', viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Daily and cumulative win rate' });
  root.append(svg('title', {}, 'Win rate by day'), svg('desc', {}, rows.map(r => `${r.day}: daily ${fmt(r.winRate, 1)}%, cumulative ${fmt(r.cumulativeWinRate, 1)}%`).join('; ')));
  for (const v of [0, 50, 100]) root.append(svg('line', { x1: L, x2: W - R, y1: y(v), y2: y(v), stroke: 'var(--line)' }), svg('text', { x: W - R, y: y(v) - 3, class: 'ax', 'text-anchor': 'end' }, v + '%'));
  for (const [key, dashed] of [['winRate', true], ['cumulativeWinRate', false]]) {
    const pts = rows.map((r, i) => [xs(i, rows.length), y(num(r[key]))]);
    if (pts.length > 1) root.append(svg('path', { d: curve(pts), fill: 'none', stroke: 'currentColor', 'stroke-width': dashed ? 1.4 : 2.2, 'stroke-dasharray': dashed ? '4 4' : '', opacity: dashed ? .55 : 1, pathLength: dashed ? '' : 1, class: dashed ? '' : 'draw' }));
    else root.append(svg('circle', { cx: pts[0][0], cy: pts[0][1], r: dashed ? 4 : 2.5, fill: 'currentColor', opacity: dashed ? .5 : 1 }));
  }
  [0, rows.length - 1].filter((v, i, a) => a.indexOf(v) === i).forEach(i => root.append(svg('text', { x: xs(i, rows.length), y: H - 8, class: 'ax', 'text-anchor': i ? 'end' : 'start' }, rows[i].day.slice(5))));
  return root;
}

function countUp(el, to, text) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) { el.textContent = text(to); return; }
  const t0 = performance.now();
  const step = now => { const k = Math.min(1, (now - t0) / 1100), e = 1 - Math.pow(1 - k, 4); el.textContent = text(to * e); if (k < 1 && el.isConnected) requestAnimationFrame(step); else el.textContent = text(to); };
  requestAnimationFrame(step);
}

const RANGES = [['All', 0], ['30D', 30], ['7D', 7]];
export function renderAnalytics(data, range = 0) {
  const all = [...data.series].sort((a, b) => a.day.localeCompare(b.day));
  const cutoff = range ? new Date(Date.now() - range * 864e5).toISOString().slice(0, 10) : '';
  const rows = all.filter(r => r.day >= cutoff), s = summarize(rows);
  const root = h('div', {});
  let i = 0; const rise = el => { el.classList.add('rise'); el.style.setProperty('--i', i++); return el; };
  if (!rows.length || !s.trades) {
    root.append(rise(h('div', { class: 'pane empty' }, h('div', { class: 'orb' }), h('div', {}, all.length ? 'No closed trades in this range.' : 'No closed trades yet.'), h('div', { class: 'small', style: { marginTop: '6px' } }, 'Stats appear here after the bot completes its first trade.'))));
    return root;
  }
  const hero = h('div', { class: 'hero' }, '0.00');
  root.append(rise(h('div', { class: 'pane' }, h('div', { class: 'cap' }, 'Net P&L'), hero, h('div', { class: 'sub' }, `${fmt(s.trades, 0)} closed trades · ${rows.length} day${rows.length > 1 ? 's' : ''} · since ${rows[0].day}`))));
  countUp(hero, s.net, v => sgn(v));

  const C = 2 * Math.PI * 54, ring = svg('svg', { viewBox: '0 0 132 132', 'aria-hidden': 'true' });
  ring.append(svg('circle', { class: 'tr', cx: 66, cy: 66, r: 54, fill: 'none', 'stroke-width': 7 }),
    svg('circle', { class: 'pg', cx: 66, cy: 66, r: 54, fill: 'none', 'stroke-width': 7, 'stroke-dasharray': C, 'stroke-dashoffset': C }));
  const pct = h('b', {}, '0%');
  const seg = (n, o) => h('i', { style: { flex: '0 0 auto', width: '0%', background: 'var(--ink)', opacity: o } });
  const mixW = seg(0, 1), mixB = seg(0, .5), mixL = seg(0, .22);
  root.append(rise(h('div', { class: 'pane' }, h('div', { class: 'cap' }, 'Win rate'), h('div', { class: 'split', style: { marginTop: '12px' } },
    h('div', { class: 'ring', role: 'img', 'aria-label': `Win rate ${fmt(s.winRate, 1)} percent` }, ring, pct),
    h('div', { class: 'legend' }, ...[['Wins', s.wins], ['Losses', s.losses], ['Breakeven', s.breakeven]].map(([l, v]) => h('div', {}, h('span', { class: 'sub' }, l), h('b', { class: 'num' }, fmt(v, 0))))))
    , h('div', { class: 'mix' }, mixW, mixB, mixL))));
  requestAnimationFrame(() => requestAnimationFrame(() => {
    ring.querySelector('.pg').setAttribute('stroke-dashoffset', C * (1 - s.winRate / 100));
    [[mixW, s.wins], [mixB, s.breakeven], [mixL, s.losses]].forEach(([el, v]) => { el.style.width = v / s.trades * 100 + '%'; });
    countUp(pct, s.winRate, v => Math.round(v) + '%');
  }));

  const chartPane = (title, hint, build) => { const p = h('div', { class: 'pane', style: { position: 'relative' } }, h('div', { class: 'cap' }, title)); p.append(build(p)); if (hint) p.append(h('div', { class: 'sub', style: { marginTop: '8px', fontSize: '12px' } }, hint)); return rise(p); };
  const hasPnl = rows.every(r => Number.isFinite(Number(r.netPnl)));
  if (hasPnl) root.append(chartPane('Equity curve', 'Touch and drag to inspect a day.', p => equityChart(rows, p)), chartPane('Daily P&L', 'Solid: profit day · Outline: loss day', () => barChart(rows, 'netPnl', 'Profit and loss by day', true)));
  root.append(chartPane('Win rate over time', 'Solid: cumulative · Dashed: daily', () => lineChart(rows)), chartPane('Trades per day', '', () => barChart(rows, 'trades', 'Closed trades per day', false)));

  const tiles = [['Profit factor', s.factor === null ? '–' : fmt(s.factor)], ['Avg per trade', sgn(s.perTrade)], ['Best day', sgn(s.bestDay)], ['Worst day', sgn(s.worstDay)],
    ['Max drawdown', fmt(s.drawdown)], ['Green days', `${s.green} / ${rows.length}`], ['Best green streak', `${s.best} day${s.best === 1 ? '' : 's'}`], ['Trades per day', fmt(s.perDay, 1)]];
  const grid = h('div', { class: 'grid' }, tiles.map(([l, v]) => h('div', { class: 'tile' }, h('div', { class: 'cap' }, l), h('b', {}, v))));
  root.append(rise(grid), rise(h('p', { class: 'sub', style: { fontSize: '12px', marginTop: '16px', overflowWrap: 'anywhere' } }, (data.demo ? 'Demo preview, simulated data. ' : '') + data.scope + ' Drawdown, streaks and profit factor are measured per day.')));
  return root;
}

export async function openAnalytics() {
  if (active) return;
  const session = B.session();
  const content = h('div', {}, h('div', { class: 'sk' }), h('div', { class: 'sk' }), h('div', { class: 'sk' }));
  const seg = h('div', { class: 'seg' }), mark = h('i', {});
  const back = h('button', { class: 'back', 'aria-label': 'Back', onclick: closeAnalytics }, '‹');
  const el = h('div', { id: 'an', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Analytics' }, h('div', { class: 'wrap' }, h('div', { class: 'bar2' }, back, h('div', { class: 'ttl' }, 'Analytics'), seg), content));
  document.body.append(el);
  active = { el };
  requestAnimationFrame(() => el.classList.add('on'));
  const data = await B.analytics();
  if (session !== B.session() || !active || active.el !== el) return;
  if (!data.ok) {
    content.replaceChildren(h('div', { class: 'pane empty' }, h('div', { class: 'orb' }), h('div', {}, data.error || 'Could not load analytics.'), h('button', { class: 'btn ghost sm', style: { marginTop: '16px' }, onclick: () => { closeAnalytics(); setTimeout(openAnalytics, 480); } }, 'Retry')));
    return;
  }
  let range = 0;
  const paint = () => {
    seg.replaceChildren(mark, ...RANGES.map(([label, days]) => h('button', { 'aria-pressed': String(days === range), onclick: () => { range = days; paint(); } }, label)));
    requestAnimationFrame(() => { const b = seg.querySelector('[aria-pressed=true]'); mark.style.width = b.offsetWidth + 'px'; mark.style.transform = `translateX(${b.offsetLeft - 3}px)`; });
    content.replaceChildren(renderAnalytics(data, range));
    el.scrollTop = Math.min(el.scrollTop, 40);
  };
  paint();
}
