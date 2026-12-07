// Black-and-white "running code" box. The scrolling text is decoration only; the verdict comes from the real server status.
import { h } from './ui.js';
import { B } from './native.js';
import { friendly } from './friendly.js';

const WORDS = ['handshake', 'route', 'cipher', 'gold.feed', 'm5.sync', 'auth.token', 'tunnel', 'packet', 'ledger', 'node'];
const hex = n => Array.from({ length: n }, () => '0123456789ABCDEF'[Math.random() * 16 | 0]).join('');
const fakeLine = () => `> ${WORDS[Math.random() * WORDS.length | 0]} 0x${hex(4)} ${hex(8)} ${hex(4)}`;

function makeBox(caption, first) {
  const log = h('pre', { 'aria-hidden': 'true', style: { flex: '1', margin: '12px 0', overflow: 'hidden', fontSize: '12px', lineHeight: '1.5', color: '#fff', display: 'flex', flexDirection: 'column', justifyContent: 'flex-end' } });
  const verdict = h('div', { role: 'status', style: { fontWeight: '700', fontSize: '15px', color: '#fff' } }, first);
  const button = h('button', { class: 'btn ghost sm', style: { marginTop: '12px', color: '#fff' }, onclick: () => ui.close() }, 'Hide');
  const box = h('div', { style: { width: 'min(88vw, 340px)', height: 'min(88vw, 340px)', boxSizing: 'border-box', padding: '18px', borderRadius: '28px', background: '#000', border: '1px solid #444', boxShadow: '0 0 60px -10px rgba(255,255,255,.3)', display: 'flex', flexDirection: 'column', fontFamily: 'monospace' } },
    h('div', { style: { fontSize: '11px', color: '#999' } }, caption), log, verdict, button);
  const wrap = h('div', { id: 'signin', style: { position: 'fixed', inset: '0', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(0,0,0,.75)', zIndex: '55' } }, box);
  document.body.append(wrap);
  const lines = [], timers = [];
  let done = false;
  timers.push(setInterval(() => { lines.push(fakeLine()); if (lines.length > 11) lines.shift(); log.textContent = lines.join('\n'); }, 110));
  const ui = {
    get done() { return done; },
    every(fn, ms) { timers.push(setInterval(fn, ms)); },
    finish(ok, message) {
      if (done) return;
      done = true; timers.forEach(clearInterval);
      verdict.textContent = (ok ? '✔ ' : '✖ ') + message;
      box.style.borderColor = '#fff'; button.textContent = 'Close';
    },
    close() { done = true; timers.forEach(clearInterval); wrap.remove(); },
  };
  return ui;
}

// Shown while a broker login is being verified. `settle` receives what B.saveLogin returned.
export function openSignIn() {
  document.getElementById('signin')?.remove();
  const session = B.session(), started = Date.now();
  const ui = makeBox('Visual effect while MT5 signs in', 'Signing in…');
  let result = null;
  ui.every(() => {
    if (session !== B.session()) { ui.close(); return; }
    if (Date.now() - started < 2000) return;
    if (result === true) { ui.finish(true, 'SIGNED IN. Ready to Start.'); return; }
    if (result !== 'pending') return;
    const st = B.status();
    if (st.link === 'ok' && !st.idleStarting) {
      if (st.conn) ui.finish(true, 'SIGNED IN. Ready to Start.');
      else if (st.err) ui.finish(false, 'FAILED. ' + friendly(st.err));
    }
    if (Date.now() - started > 150000) ui.finish(false, 'FAILED. No answer yet. Check the Live tab.');
  }, 500);
  return { settle(outcome, message) { if (outcome === false) ui.finish(false, 'FAILED. ' + (friendly(message) || 'Could not save the login.')); else result = outcome; }, close: ui.close };
}

// Shown while GoldGrid starts. The end state is what the server reports, not a timer.
export function openStart() {
  if (document.getElementById('signin')) return;
  const session = B.session(), started = Date.now();
  const ui = makeBox('Visual effect while GoldGrid starts', 'Starting GoldGrid…');
  ui.every(() => {
    if (session !== B.session()) { ui.close(); return; }
    const st = B.status(), age = Date.now() - started;
    if (st.link !== 'ok') { if (age > 20000) ui.finish(false, 'FAILED. ' + (friendly(B.why()) || 'Lost the server.')); return; }
    if (st.run && !st.starting) ui.finish(true, 'STARTED. GoldGrid is running.');
    else if (!st.starting && !st.run && age > 1500) { if (st.err) ui.finish(false, 'FAILED. ' + friendly(st.err)); else ui.close(); } // no error: you cancelled
    else if (age > 150000) ui.finish(false, 'FAILED. No answer yet. Check the Live tab.');
  }, 500);
}
