#!/usr/bin/env node
// TEST FIXTURE ONLY. Stands in for "python": answers the process probe and plays the data reader (goldgrid-monitor.py).
'use strict';
(function main() {
  const fs = require('fs'), path = require('path');
  const script = process.argv.find(a => /\.py$/.test(a)) || '';
  if (/procs\.py$/.test(script)) { console.log('0'); return; } // no terminal that this process did not start itself
  if (!/goldgrid-monitor\.py$/.test(script)) { console.error('sim-reader: unsupported script ' + script); process.exit(2); }
  const data = process.env.KANAIRY_DATA, home = path.dirname(data), modeFile = path.join(home, 'sim', 'mode.json');
  const began = Date.now();
  setInterval(() => {
    let m = null; try { m = JSON.parse(fs.readFileSync(modeFile, 'utf8')); } catch { /* no terminal is open */ }
    const base = { at: Date.now() / 1000, login: process.env.KANAIRY_LOGIN, server: process.env.KANAIRY_SERVER, symbol: process.env.KANAIRY_SYMBOL };
    // 'after-restart': a reader that was started right with the terminal gets no answer; one restarted later does.
    const works = !!m && (m.bridge === 'ok' || (m.bridge === 'after-restart' && began - m.at > 600));
    const snapshot = works
      ? { ...base, up: true, err: '', tradeMode: 0, accountTradeAllowed: m.trade !== false, terminalTradeAllowed: true, tradeAllowed: m.trade !== false && !!m.expert, balance: 1000, equity: 1000, bid: 1, ask: 1, spread: 0, pos: [], orders: [] }
      : { ...base, up: false, err: "IdentityError: initialize failed: (-10005, 'IPC timeout')" };
    const tmp = path.join(data, 'monitor.json.sim'); fs.writeFileSync(tmp, JSON.stringify(snapshot)); fs.renameSync(tmp, path.join(data, 'monitor.json'));
  }, 250);
})();
