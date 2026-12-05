// Sign-in box: scrolling "hacker" text is decoration only. The verdict comes from the real server status.
import { h } from './ui.js';
import { B } from './native.js';
import { friendly } from './friendly.js';

const WORDS = ['handshake', 'route', 'cipher', 'gold.feed', 'm5.sync', 'auth.token', 'tunnel', 'packet', 'ledger', 'node'];
const hex = n => Array.from({ length: n }, () => '0123456789ABCDEF'[Math.random() * 16 | 0]).join('');
const fakeLine = () => `> ${WORDS[Math.random() * WORDS.length | 0]} 0x${hex(4)} ${hex(8)} ${hex(4)}`;

export function openSignIn() {
  const session = B.session();
  const log = h('pre', { 'aria-hidden': 'true', style: { flex: '1', margin: '12px 0', overflow: 'hidden', fontSize: '12px', lineHeight: '1.5', color: '#fff', display: 'flex', flexDirection: 'column', justifyContent: 'flex-end' } });
  const verdict = h('div', { role: 'status', style: { fontWeight: '700', fontSize: '15px', color: '#fff' } }, 'Signing in…');
  const button = h('button', { class: 'btn ghost sm', style: { marginTop: '12px', color: '#fff' }, onclick: () => close() }, 'Hide');
  const box = h('div', { style: { width: 'min(88vw, 340px)', height: 'min(88vw, 340px)', boxSizing: 'border-box', padding: '18px', borderRadius: '28px', background: '#000', border: '1px solid #444', boxShadow: '0 0 60px -10px rgba(255,255,255,.3)', display: 'flex', flexDirection: 'column', fontFamily: 'monospace' } },
    h('div', { style: { fontSize: '11px', color: '#999' } }, 'Visual effect while MT5 signs in'), log, verdict, button);
  const wrap = h('div', { id: 'signin', style: { position: 'fixed', inset: '0', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(0,0,0,.75)', zIndex: '55' } }, box);
  document.body.append(wrap);
  const lines = [];
  let done = false, result = null;
  const started = Date.now();
  const scroll = setInterval(() => { lines.push(fakeLine()); if (lines.length > 11) lines.shift(); log.textContent = lines.join('\n'); }, 110);
  function finish(ok, message) {
    if (done) return;
    done = true; clearInterval(scroll); clearInterval(watch);
    verdict.textContent = ok ? '✔ SIGNED IN. Ready to Start.' : '✖ FAILED. ' + message;
    verdict.style.color = ok ? '#fff' : '#fff';
    box.style.borderColor = ok ? '#fff' : '#fff';
    button.textContent = 'Close';
  }
  const watch = setInterval(() => {
    if (session !== B.session()) { close(); return; }
    if (Date.now() - started < 2000) return;
    if (result === true) { finish(true); return; }
    if (result !== 'pending') return;
    const st = B.status();
    if (st.link === 'ok' && !st.idleStarting) {
      if (st.conn) finish(true);
      else if (st.err) finish(false, friendly(st.err));
    }
    if (Date.now() - started > 150000) finish(false, 'No answer yet. Check the Live tab.');
  }, 500);
  function close() { done = true; clearInterval(scroll); clearInterval(watch); wrap.remove(); }
  // `outcome` is what B.saveLogin returned: true, 'pending' or false.
  return { settle(outcome, message) { if (outcome === false) finish(false, friendly(message) || 'Could not save the login.'); else result = outcome; }, close };
}
