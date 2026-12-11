// Black-and-white "running code" box shown while MT5 signs in. Dim lines are decoration; bright lines are the
// server's real steps. The verdict comes from the real server status, and the box never gives up while the
// server is still trying: temporary problems are retried by the server on its own.
import { h } from './ui.js';
import { B } from './native.js';
import { friendly } from './friendly.js';

const WORDS = ['handshake', 'route', 'cipher', 'gold.feed', 'm5.sync', 'auth.token', 'tunnel', 'packet', 'ledger', 'node'];
const hex = n => Array.from({ length: n }, () => '0123456789ABCDEF'[Math.random() * 16 | 0]).join('');
const fakeLine = () => `> ${WORDS[Math.random() * WORDS.length | 0]} 0x${hex(4)} ${hex(8)} ${hex(4)}`;
const GIVE_UP_MS = 10 * 60 * 1000; // after this the box says "still connecting in the background" (it is not an error)
const IDLE_FAIL_POLLS = 6; // server reports an error and nothing is working on it for 3 s: that is the answer

function makeBox(caption, first) {
  const log = h('div', { 'aria-hidden': 'true', style: { flex: '1', margin: '12px 0', overflow: 'hidden', fontSize: '12px', lineHeight: '1.5', whiteSpace: 'pre', display: 'flex', flexDirection: 'column', justifyContent: 'flex-end' } });
  const verdict = h('div', { role: 'status', style: { fontWeight: '700', fontSize: '15px', color: '#fff' } }, first);
  const button = h('button', { class: 'btn ghost sm', style: { marginTop: '12px', color: '#fff' }, onclick: () => ui.close() }, 'Hide');
  const box = h('div', { style: { width: 'min(88vw, 340px)', height: 'min(88vw, 340px)', boxSizing: 'border-box', padding: '18px', borderRadius: '28px', background: '#000', border: '1px solid #444', boxShadow: '0 0 60px -10px rgba(255,255,255,.3)', display: 'flex', flexDirection: 'column', fontFamily: 'monospace' } },
    h('div', { style: { fontSize: '11px', color: '#999' } }, caption), log, verdict, button);
  const wrap = h('div', { id: 'signin', style: { position: 'fixed', inset: '0', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(0,0,0,.75)', zIndex: '55' } }, box);
  document.body.append(wrap);
  const lines = [], timers = [];
  let done = false;
  const draw = () => log.replaceChildren(...lines.map(l => h('div', { style: { color: l.real ? '#fff' : '#777', fontWeight: l.real ? '700' : '400' } }, l.text)));
  const push = (text, real) => { lines.push({ text, real }); if (lines.length > 11) lines.shift(); draw(); };
  timers.push(setInterval(() => push(fakeLine(), false), 110));
  const ui = {
    get done() { return done; },
    every(fn, ms) { timers.push(setInterval(fn, ms)); },
    say(text) { if (!done) push('> ' + text, true); },
    note(text) { if (!done) verdict.textContent = text; },
    // ok: true = signed in, false = refused, null = not an error, just not finished
    finish(ok, message) {
      if (done) return;
      done = true; timers.forEach(clearInterval);
      verdict.textContent = (ok === true ? '✔ ' : ok === false ? '✖ ' : '• ') + message;
      box.style.borderColor = '#fff'; button.textContent = 'Close';
    },
    close() { done = true; timers.forEach(clearInterval); wrap.remove(); },
  };
  return ui;
}

// What the person reads for the server's current step.
export function stepText(st) {
  if (!st) return '';
  if (st.retrying) return `Trying again by itself in ${Math.max(0, Number(st.retryIn) || 0)} s…`;
  return typeof st.phase === 'string' ? st.phase : '';
}

// Shown while a broker login is being verified. `settle` receives what B.saveLogin returned.
export function openSignIn() {
  document.getElementById('signin')?.remove();
  const session = B.session(), started = Date.now();
  const ui = makeBox('Live status from your server', 'Signing in…');
  let result = null, lastStep = '', noWork = 0;
  ui.every(() => {
    if (session !== B.session()) { ui.close(); return; }
    const waited = Date.now() - started;
    if (waited < 2000) return;
    if (result === true) { ui.finish(true, 'SIGNED IN. Ready to Start.'); return; }
    if (result !== 'pending') return;
    const st = B.status();
    const step = stepText(st);
    // One bright line per real change (the countdown changes every second, so it only updates the verdict text).
    const key = st.retrying ? 'retry:' + (st.attempts || 0) + ':' + (st.err || '') : step;
    if (key && key !== lastStep) { lastStep = key; ui.say(st.retrying ? (friendly(st.err) || 'Trying again by itself') : step); }
    if (st.retrying) ui.note((friendly(st.err) ? friendly(st.err) + ' ' : '') + 'Next try in ' + Math.max(0, Number(st.retryIn) || 0) + ' s.');
    else if (step) ui.note(step);
    if (st.link !== 'ok') { if (waited > 60000) ui.finish(null, 'Cannot reach the server right now. It keeps trying; check the Live tab.'); return; }
    if (st.conn && !st.idleStarting) { ui.finish(true, 'SIGNED IN. Ready to Start.'); return; }
    // Only a refusal that needs the person (wrong login, read-only password...) ends the box with a failure.
    if (st.rejected && !st.idleStarting) { ui.finish(false, 'FAILED. ' + (friendly(st.err) || 'Check your login, password and server.')); return; }
    if (st.err && !st.idleStarting && !st.retrying) {
      if (++noWork >= IDLE_FAIL_POLLS) ui.finish(false, 'FAILED. ' + friendly(st.err));
    } else noWork = 0;
    if (waited > GIVE_UP_MS) ui.finish(null, 'Still connecting in the background. You can close this and check the Live tab.');
  }, 500);
  return { settle(outcome, message) { if (outcome === false) ui.finish(false, 'FAILED. ' + (friendly(message) || 'Could not save the login.')); else result = outcome; }, close: ui.close };
}
