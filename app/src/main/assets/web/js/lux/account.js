import { h, field, toast, sheet } from './ui.js';
import { B } from './native.js';
import { openSignIn } from './signin.js';

export function mountAccount(root, refresh) {
  const body = h('div');
  function render() {
    const info = B.info(), linked = B.link() === 'ok';
    const login = h('input', { type: 'text', inputmode: 'numeric', value: info.login || '', autocomplete: 'off' });
    const server = h('input', { type: 'text', value: info.server || '', autocapitalize: 'off', autocomplete: 'off', placeholder: 'e.g. ICMarketsSC-Demo' });
    const pw = h('input', { type: 'password', autocomplete: 'off', autocapitalize: 'none', autocorrect: 'off', spellcheck: 'false', placeholder: info.hasPw ? 'Saved on your server. Type to replace' : '' });
    const sym = h('input', { type: 'text', value: info.symbol || 'XAUUSD', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false', placeholder: 'Exactly as MT5 shows it, e.g. XAUUSD.m' });
    let saving = false, saveButton;
    const doSave = async () => {
      if (!login.value.trim() || !server.value.trim()) { toast('Enter your login and server'); return false; }
      if (saving) return false;
      saving = true;
      if (saveButton) { saveButton.disabled = true; saveButton.textContent = 'Verifying…'; }
      try {
        const box = openSignIn(), previous = B.onError;
        let ok = false, message = '';
        const capture = m => { message = m; }; // the box shows the real error instead of a toast
        B.onError = capture;
        try { ok = await B.saveLogin(login.value.trim(), server.value.trim(), pw.value.trim(), sym.value.trim() || 'XAUUSD'); }
        catch (e) { message = e?.message; }
        finally { if (B.onError === capture) B.onError = previous; box.settle(ok, message); }
        if (ok) { pw.value = ''; refresh(); }
        return ok;
      } finally {
        saving = false;
        if (saveButton?.isConnected) { saveButton.disabled = false; saveButton.textContent = 'Save login'; }
      }
    };
    saveButton = h('button', { class: 'btn solid', onclick: async () => { if (await doSave()) render(); } }, 'Save login');
    // Asks the server to try again right now with the login it already has: no re-typing, no second login.
    const reconnect = async () => {
      if (!info.login || !info.hasPw) { toast('Save your broker login first'); return; }
      const box = openSignIn(), previous = B.onError;
      let message = '';
      const capture = m => { message = m; };
      B.onError = capture;
      let r;
      try { r = await B.launch(); } catch (e) { r = { ok: false, error: e?.message }; } finally { if (B.onError === capture) B.onError = previous; }
      if (r?.ok) box.settle('pending'); else box.settle(false, r?.error || message || 'Could not reconnect');
    };
    body.replaceChildren(
      h('h1', {}, 'Account'), h('p', { class: 'lead' }, 'Enter your MT5 broker login here once; it is separate from your app code in Connect. The server saves it and signs MT5 in automatically. Start reuses it, so you do not log in again.'),
      linked ? '' : h('div', { class: 'card flat', style: { marginBottom: '16px' } }, h('div', { class: 'small mute' }, 'Enter your code in the Connect tab first.')),
      h('div', { class: 'card' }, field('Login', login), field('Server', server), field('Password', pw, 'Sent signed to your own server and stored encrypted there.'), field('Symbol to trade', sym),
        h('div', { class: 'btns' }, saveButton,
          info.login ? h('button', { class: 'btn ghost', onclick: () => sheet({ title: 'Remove login?', body: 'Your saved login, server and password are deleted from your server.', actions: [{ label: 'Keep' }, { label: 'Remove', solid: true, run: async () => { await B.clearLogin(); refresh(); render(); } }] }) }, 'Remove') : null)),
      h('div', { class: 'card' }, h('h2', {}, 'Reconnect MT5'), h('p', { class: 'mute', style: { marginTop: 0 } }, 'You normally never need this: the server signs in and reconnects by itself, and tries again if something goes wrong. Use it only to make the server try again right now with your saved login.'),
        h('div', { class: 'btns', style: { marginTop: '6px' } }, h('button', { class: 'btn solid', onclick: reconnect }, 'Reconnect now'))),
      h('div', { class: 'card flat' }, h('div', { class: 'small mute' }, 'To watch trades live, sign in to the same account in the MT5 app on this phone. Trades appear there as the bot places them. Avoid trading by hand while the bot runs.')));
  }
  render();
  root.append(body);
  return { render };
}
