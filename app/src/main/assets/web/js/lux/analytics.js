import { h, fmt, sgn, sheet } from './ui.js';
import { B } from './native.js';

const NS = 'http://www.w3.org/2000/svg';
const svgNode = (name, attrs, text) => {
  const node = document.createElementNS(NS, name);
  for (const [key, value] of Object.entries(attrs || {})) node.setAttribute(key, String(value));
  if (text !== undefined) node.textContent = text;
  return node;
};
let active = null;
B.onSessionChange(() => {
  if (!active) return;
  active.body.replaceChildren();
  active.close();
  active = null;
});

// All coordinates come from server values. No sample points or external chart library.
export function chart(rows, counts = false) {
  const width = 360, height = 150, left = 36, right = 12, top = 10, bottom = 30;
  const plotW = width - left - right, plotH = height - top - bottom;
  const max = counts ? Math.max(1, ...rows.map(r => r.trades)) : 100;
  const x = i => left + plotW * (i + .5) / rows.length;
  const y = value => top + plotH * (1 - value / max);
  const svg = svgNode('svg', { viewBox: `0 0 ${width} ${height}`, width: '100%', role: 'img', 'aria-label': counts ? 'Closed trades per day' : 'Daily and cumulative win rate, from zero to 100 percent', style: 'display:block;max-width:100%;color:var(--ink)' });
  svg.append(svgNode('title', {}, counts ? 'Closed trades by day' : 'Win rate by day'));
  svg.append(svgNode('desc', {}, rows.map(r => counts ? `${r.day}: ${r.trades} closed trades` : `${r.day}: daily ${fmt(r.winRate, 1)}%, cumulative ${fmt(r.cumulativeWinRate, 1)}%`).join('; ')));
  for (const value of [0, max / 2, max]) {
    svg.append(svgNode('line', { x1: left, y1: y(value), x2: width - right, y2: y(value), stroke: 'var(--line2)', 'stroke-width': 1 }));
    svg.append(svgNode('text', { x: left - 6, y: y(value) + 4, fill: 'var(--ink2)', 'font-size': 10, 'text-anchor': 'end' }, counts ? fmt(value, value % 1 ? 1 : 0) : value + '%'));
  }
  if (counts) {
    const barW = Math.max(.3, plotW / rows.length * .65);
    rows.forEach((row, i) => {
      const bar = svgNode('rect', { x: x(i) - barW / 2, y: y(row.trades), width: barW, height: plotH * row.trades / max, rx: Math.min(2, barW / 2), fill: 'currentColor' });
      bar.append(svgNode('title', {}, `${row.day}: ${row.trades} closed trades`));
      svg.append(bar);
    });
  } else {
    for (const [key, dashed] of [['winRate', true], ['cumulativeWinRate', false]]) {
      const attrs = { points: rows.map((row, i) => `${x(i)},${y(row[key])}`).join(' '), fill: 'none', stroke: 'currentColor', 'stroke-width': dashed ? 1.5 : 2, 'stroke-linejoin': 'round' };
      if (dashed) { attrs['stroke-dasharray'] = '4 3'; attrs.opacity = '.5'; }
      svg.append(svgNode('polyline', attrs));
      // A single real day must be visible without inventing a second data point.
      if (rows.length === 1) svg.append(svgNode('circle', { cx: x(0), cy: y(rows[0][key]), r: dashed ? 3.5 : 2, fill: 'currentColor', opacity: dashed ? '.5' : '1' }));
    }
  }
  const labels = [...new Set([0, Math.floor((rows.length - 1) / 2), rows.length - 1])];
  labels.forEach(i => svg.append(svgNode('text', { x: x(i), y: height - 8, fill: 'var(--ink2)', 'font-size': 10, 'text-anchor': 'middle' }, rows[i].day.slice(5) || rows[i].day)));
  return svg;
}

// Derived only from the server's daily results, so drawdown and profit factor are day-level.
export function advanced(rows, totals) {
  let equity = 0, peak = 0, drawdown = 0, gain = 0, loss = 0;
  for (const { netPnl } of rows) {
    equity += netPnl; peak = Math.max(peak, equity); drawdown = Math.max(drawdown, peak - equity);
    if (netPnl > 0) gain += netPnl; else loss -= netPnl;
  }
  const days = rows.map(r => r.netPnl);
  return { perTrade: totals.trades ? totals.netPnl / totals.trades : 0, best: Math.max(...days), worst: Math.min(...days),
    greenDays: days.filter(v => v > 0).length, drawdown, factor: loss ? gain / loss : null };
}

export function renderAnalytics(data) {
  const totals = data.totals;
  const metric = (label, value) => h('div', { class: 'rule row' }, h('span', { class: 'grow' }, label), h('b', { class: 'num' }, value));
  const rows = [...data.series].sort((a, b) => a.day.localeCompare(b.day));
  const result = h('div', {},
    h('p', { class: 'small mute', style: { marginTop: 0, overflowWrap: 'anywhere' } }, data.demo ? 'Demo preview — simulated data, not live trades.' : 'Closed trade history'),
    h('p', { class: 'small faint', style: { overflowWrap: 'anywhere' } }, data.scope),
    metric('Total closed trades', fmt(totals.trades, 0)),
    metric('Wins', fmt(totals.wins, 0)), metric('Losses', fmt(totals.losses, 0)), metric('Breakeven', fmt(totals.breakeven, 0)),
    metric('Win rate', totals.trades ? fmt(totals.winRate, 1) + '%' : '–'),
    metric('Net P&L (account currency)', sgn(totals.netPnl)), metric('Trades opened', fmt(totals.opens, 0)));
  if (rows.length && rows.every(r => Number.isFinite(r.netPnl))) {
    const s = advanced(rows, totals);
    result.append(h('h2', { style: { marginTop: '22px' } }, 'Advanced'),
      metric('Average P&L per trade', sgn(s.perTrade)), metric('Best day', sgn(s.best)), metric('Worst day', sgn(s.worst)),
      metric('Profitable days', `${s.greenDays} of ${rows.length}`), metric('Largest drop from peak (daily)', fmt(s.drawdown)),
      metric('Daily profit factor', s.factor === null ? '–' : fmt(s.factor)));
  }
  result.append(h('h2', { style: { marginTop: '22px' } }, 'Win rate'));
  if (rows.length) {
    result.append(chart(rows), h('div', { class: 'small faint' }, 'Solid: cumulative · Dashed: daily · Percent'));
  } else result.append(h('p', { class: 'small mute' }, totals.trades ? 'No daily history available.' : 'No closed trades yet.'));
  result.append(h('h2', { style: { marginTop: '22px' } }, 'Trade count'));
  result.append(rows.length ? chart(rows, true) : h('p', { class: 'small mute' }, 'No closed trade history to chart.'));
  return result;
}

export async function openAnalytics() {
  const session = B.session();
  const body = h('div', { role: 'status', 'aria-live': 'polite', style: { maxHeight: 'calc(80vh - 140px)', overflowY: 'auto', color: 'var(--ink)' } }, 'Loading analytics…');
  const close = sheet({ title: 'Analytics', body, actions: [{ label: 'Close' }] });
  const view = { body, close };
  active = view;
  const data = await B.analytics();
  if (session !== B.session() || active !== view) return;
  if (!data.ok) {
    body.replaceChildren(h('p', { class: 'small mute' }, data.error || 'Could not load analytics.'), h('button', { class: 'btn ghost sm', onclick: openAnalytics }, 'Retry'));
    return;
  }
  body.replaceChildren(renderAnalytics(data));
}
