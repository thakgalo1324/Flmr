import { h, icon, fmt, px, sgn, clock, sheet, toast } from './ui.js';
import { B } from './native.js';
import { openAnalytics } from './analytics.js';
import { friendly } from './friendly.js';

export function mountLive(root, go, setPill) {
  const bigNum = h('span', { class: 'num' }, '0.00');
  const sign = h('small', {}, '');
  const big = h('div', { class: 'big' }, sign, bigNum);
  const bal = h('b', { class: 'num' }, '–'), eqt = h('b', { class: 'num' }, '–');
  const hero = h('div', { class: 'hero' }, big, h('div', { class: 'cap' }, 'Today'),
    h('div', { class: 'duo' }, h('div', {}, bal, h('span', {}, 'Balance')), h('div', {}, eqt, h('span', {}, 'Equity'))));

  // crown: press and hold to start, tap to stop
  const face = h('div', { class: 'face' }, h('div', {}, h('b', {}, 'Start'), h('i', {}, 'Hold')));
  const crown = h('div', { class: 'crown off', role: 'button', tabindex: '0', 'aria-label': 'Start or stop the bot' },
    (() => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('viewBox', '0 0 184 184');
      s.innerHTML = '<circle class="track" cx="92" cy="92" r="86"/><circle class="prog" cx="92" cy="92" r="86"/>'; return s; })(), face);
  const hint = h('div', { class: 'hint' }, '');
  let holdT = null, S = { run: false }, canStart = false, pending = null, closeConfirm = null;
  const cancel = () => { if (holdT) { clearTimeout(holdT); holdT = null; } crown.classList.remove('hold'); };
  async function control(action) {
    if (pending || S.closing) return;
    cancel();
    const operation = { action, session: B.session() };
    pending = operation; tick();
    try {
      const result = await (action === 'kill' ? B.kill() : B.run(action === 'start'));
      if (operation.session !== B.session()) return;
      if (result?.ok) {
        const state = B.status();
        toast(action === 'kill' ? 'Close-all request accepted. Check open trades.' : action === 'stop' ? 'Stopped. Open trades keep their stops.' : state.run && !state.starting ? 'Started' : 'Starting GoldGrid in MT5…');
      }
      // B.run / B.kill report rejected requests through B.onError, never success.
    } catch (error) { if (operation.session === B.session()) B.onError(error?.message || 'Could not reach the server'); }
    finally { if (pending === operation) { pending = null; tick(); } }
  }
  const begin = () => { if (pending || S.run || S.starting || !canStart || holdT) return; crown.classList.add('hold'); holdT = setTimeout(() => { cancel(); if (canStart) control('start'); }, 760); };
  crown.addEventListener('pointerdown', e => { e.preventDefault(); if (pending) return; if (S.run || S.starting) control('stop'); else begin(); });
  ['pointerup', 'pointerleave', 'pointercancel'].forEach(ev => crown.addEventListener(ev, cancel));
  crown.addEventListener('keydown', e => { if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) { e.preventDefault(); if (pending) return; if (S.run || S.starting) control('stop'); else begin(); } });
  crown.addEventListener('keyup', e => { if (e.key === 'Enter' || e.key === ' ') cancel(); });
  crown.addEventListener('blur', cancel);

  const steps = h('div', { class: 'card' });
  const trio = h('div', { class: 'trio' });
  const posCard = h('div', { class: 'card' }), feedCard = h('div', { class: 'card' });
  const kill = h('button', { class: 'btn ghost wide', onclick: () => { if (pending || S.closing) return; const session = B.session(); closeConfirm = sheet({ title: 'Close all and stop?', body: 'Every open trade closes at market, all pending orders are cancelled, and the bot stops.',
    actions: [{ label: 'Cancel' }, { label: 'Close all', solid: true, run: () => { if (session === B.session()) control('kill'); } }] }); } }, 'Close all and stop');
  const analyticsButton = h('button', { class: 'btn ghost sm', style: { marginTop: '10px', padding: '0 10px', fontSize: '12px' }, onclick: openAnalytics }, 'Analytics');

  root.append(hero, h('div', { class: 'crownwrap' }, crown), hint, steps, trio, posCard, feedCard, h('div', { style: { height: '8px' } }), kill);

  let feedSig = '';
  const step = (done, title, sub, action, label) => h('div', { class: 'step' + (done ? ' done' : '') },
    h('div', { class: 'tick' }, done ? icon('check', 15) : null), h('div', { class: 'grow' }, h('div', {}, title), h('div', { class: 'small mute' }, sub)),
    !done && action ? h('button', { class: 'btn sm', onclick: action }, label) : null);

  function paintPositions(st) {
    const rows = (st.pos || []).map(p => h('li', { class: 'li' },
      h('div', { class: 'badge ' + (p[1] === 0 ? 'buy' : '') }, icon(p[1] === 0 ? 'up' : 'down', 18)),
      h('div', {}, h('div', { class: 't' }, (p[1] === 0 ? 'Buy ' : 'Sell ') + fmt(p[2])), h('div', { class: 's num' }, 'at ' + px(p[3]))),
      h('div', { class: 'r pnl ' + (p[6] >= 0 ? 'up' : 'down') }, sgn(p[6]))));
    posCard.replaceChildren(h('h2', {}, 'Open trades'), rows.length ? h('ul', { class: 'list' }, rows) : h('div', { class: 'empty' }, st.run ? 'Watching the market. Nothing open yet.' : 'No open trades.'));
  }
  function paintFeed(items) {
    const sig = items.length + ':' + (items[0] ? items[0].t : 0);
    if (sig === feedSig) return;
    const first = feedSig === '';
    feedSig = sig;
    const rows = items.slice(0, 14).map((f, i) => h('li', { class: 'li' + (i === 0 && !first ? ' feedrow' : '') },
      h('div', { class: 'badge ' + (f.side === 'buy' ? 'buy' : '') }, f.k === 'sys' ? '•' : f.k === 'signal' ? '◎' : icon(f.side === 'buy' ? 'up' : 'down', 18)),
      h('div', { class: 'grow' }, h('div', { class: 't' }, f.k === 'sys' ? friendly(f.text) : f.text), h('div', { class: 's num' }, clock(f.t) + (f.price ? '   ' + px(f.price) : ''))),
      f.k === 'close' ? h('div', { class: 'r pnl ' + (f.profit >= 0 ? 'up' : 'down') }, sgn(f.profit)) : null));
    feedCard.replaceChildren(h('h2', {}, 'Activity'), rows.length ? h('ul', { class: 'list' }, rows) : h('div', { class: 'empty' }, 'Trades appear here the moment they happen.'));
  }

  function tick() {
    const st = B.status();
    // Server problems show quietly under the crown, never as a pop-up.
    const retrying = st.link === 'ok' && !!st.retrying && !st.idleStarting;
    const problem = st.link === 'ok' && !st.starting && !st.idleStarting && typeof st.err === 'string' ? (friendly(st.err) + (retrying ? ' Next try in ' + Math.max(0, Number(st.retryIn) || 0) + ' s.' : '')).trim() : '';
    const info = B.info(); // Already cached by the bridge; never retain another account's info here.
    const linked = st.link === 'ok', acct = !!(info.login && info.hasPw), ea = !!st.conn, running = !!st.run, starting = !!st.starting, preparing = !!st.idleStarting, closing = !!st.closing;
    S = { ...st, run: running };
    canStart = linked && acct && ea && !running && !starting && !preparing && !closing && !pending;
    if (!canStart) cancel();
    // hero
    const v = st.dayPnl || 0;
    sign.textContent = v < 0 ? '−' : v > 0 ? '+' : '';
    bigNum.textContent = fmt(Math.abs(v));
    bal.textContent = st.bal ? fmt(st.bal) : '–'; eqt.textContent = st.eq ? fmt(st.eq) : '–';
    // crown
    crown.classList.toggle('run', running);
    const disabled = !!pending || closing || (!running && !starting && !canStart);
    crown.classList.toggle('off', disabled);
    crown.setAttribute('aria-disabled', String(disabled));
    crown.setAttribute('aria-busy', String(!!pending || starting || preparing || closing));
    crown.setAttribute('aria-label', pending ? 'Waiting for server acknowledgement' : running || starting ? 'Stop the bot' : preparing ? 'MT5 is preparing with your saved broker login' : canStart ? 'Hold to start the bot' : 'Waiting for MT5 account readiness');
    face.firstChild.firstChild.textContent = pending ? 'Wait' : closing ? 'Closing' : starting ? 'Starting' : preparing ? 'MT5' : running ? 'Stop' : 'Start';
    face.firstChild.lastChild.textContent = pending ? 'Wait' : closing ? 'Closing' : starting ? 'Cancel' : preparing ? 'Preparing' : running ? 'Tap' : canStart ? 'Hold' : 'Wait';
    kill.disabled = !!pending || closing || !linked;
    kill.textContent = closing ? 'Closing trades…' : pending?.action === 'kill' ? 'Pending…' : 'Close all and stop';
    const strategy = (st.ea?.name || 'GoldGridscalpingMT5') + ' · ' + (st.tf || 'M5');
    hint.textContent = (st.demo ? 'Demo preview · ' : '') + (pending ? 'Waiting for server acknowledgement…' : problem ? problem : closing ? 'Closing trades… Waiting for broker confirmation.' : starting ? 'Starting ' + strategy + ' in MT5. Tap Stop to cancel.' : preparing ? (typeof st.phase === 'string' && st.phase ? st.phase + ' Trading stays off until you press Start.' : 'Signing in to MT5 with your saved broker login. Trading stays off until you press Start.') : running ? (ea ? 'Trading ' + (st.sym || 'gold') + ' · ' + strategy : 'Waiting for MT5 connection · ' + strategy)
      : !linked ? (st.link === 'badcode' ? 'Your code is not recognised. Check it in Connect' : st.link === 'offline' ? (friendly(B.why()) || 'Cannot reach the server') + '. Retrying…' : 'Enter your code in Connect') : !acct ? 'Add your broker login in Account' : !ea ? 'MT5 is connecting with your saved login. Start becomes available when the account is verified.' : 'MT5 is ready. Hold the crown to start');
    setPill(running && !starting && !closing && !pending ? 'live' : ea && !starting && !closing && !pending ? 'ready' : 'idle', !linked ? ({ unconfigured: 'No code', offline: 'Server offline', badcode: 'Wrong code', locked: 'Locked' }[st.link] || 'No code') : closing ? 'Closing trades…' : pending ? 'Waiting' : starting ? 'Starting' : preparing ? 'Preparing MT5' : running ? 'Running' : ea ? 'Ready' : retrying ? 'Reconnecting' : 'Connecting');
    // checklist, only until everything is ready
    if (linked && acct) steps.style.display = 'none';
    else {
      steps.style.display = '';
      steps.replaceChildren(h('h2', {}, 'Get ready'),
        step(linked, 'Your code', linked ? 'Connected as ' + (st.user || B.user()) : 'Enter the code you were given', () => go('setup'), 'Open'),
        step(acct, 'Broker account', acct ? info.login + ' on ' + info.server : 'Add your MT5 login so the server can trade for you', () => go('account'), 'Add'));
    }
    const closed = (st.wins || 0) + (st.losses || 0) + (st.breakeven || 0);
    const wr = closed ? Math.round(st.wins / closed * 100) + '%' : '–';
    trio.replaceChildren(h('div', {}, h('b', { class: 'num' }, String(st.dayTrades || 0)), h('span', {}, 'Orders sent')), h('div', {}, h('b', { class: 'num' }, wr), h('span', {}, 'Win rate'), analyticsButton), h('div', {}, h('b', { class: 'num' }, String((st.pos || []).length)), h('span', {}, 'Open now')));
    paintPositions(st);
    paintFeed(B.feed());
  }
  B.onSessionChange(() => { cancel(); if (closeConfirm) { closeConfirm(); closeConfirm = null; } pending = null; feedSig = ''; tick(); });
  tick();
  return { tick };
}
