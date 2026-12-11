#!/usr/bin/env node
// TEST FIXTURE ONLY. Pretends to be a private MT5 terminal: it writes the same kind of journal lines MT5 writes
// and obeys <home>/sim/scenario.json, so the server's sign-in logic can be tested without MetaTrader or a broker.
'use strict';
(function main() {
  const fs = require('fs'), path = require('path');
  const dir = __dirname, home = path.resolve(dir, '..', '..'), ctl = path.join(home, 'sim');
  const configArg = process.argv.find(a => a.startsWith('/config:'));
  setTimeout(() => process.exit(0), 150000).unref?.(); // never outlive a failed test
  if (!configArg) { setInterval(() => { if (fs.existsSync(path.join(ctl, 'halt'))) process.exit(0); }, 200); return; } // warm-up copy: just stay open
  const ini = fs.readFileSync(configArg.slice(8));
  const text = ini.toString('utf16le').replace(/^﻿/, '');
  const pick = key => (new RegExp('^' + key + '=(.*)$', 'm').exec(text) || [])[1]?.replace(/\r$/, '') || '';
  const login = pick('Login'), server = pick('Server'), password = pick('Password'), expert = pick('Expert');
  const countFile = path.join(ctl, 'launches.txt');
  let n = 0; try { n = Number(fs.readFileSync(countFile, 'utf8')) || 0; } catch { /* first launch */ }
  fs.writeFileSync(countFile, String(n + 1));
  fs.appendFileSync(path.join(ctl, 'seen.jsonl'), JSON.stringify({ launch: n + 1, login, server, password, expert }) + '\n');
  let plan = {};
  try { const list = JSON.parse(fs.readFileSync(path.join(ctl, 'scenario.json'), 'utf8')).launches; plan = list[Math.min(n, list.length - 1)] || {}; } catch { /* default */ }
  const modeFile = path.join(ctl, 'mode.json');
  fs.writeFileSync(modeFile, JSON.stringify({ launch: n + 1, at: Date.now(), bridge: plan.bridge || 'ok', trade: plan.trade !== false, expert }));
  const leave = code => { try { fs.unlinkSync(modeFile); } catch { /* gone */ } process.exit(code); };
  process.on('SIGTERM', () => leave(0));
  const logs = path.join(dir, 'Logs'); fs.mkdirSync(logs, { recursive: true });
  const d = new Date(), pad = v => String(v).padStart(2, '0');
  const file = path.join(logs, `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}.log`);
  const write = message => {
    const bom = fs.existsSync(file) ? Buffer.alloc(0) : Buffer.from([0xff, 0xfe]);
    fs.appendFileSync(file, Buffer.concat([bom, Buffer.from(`NI\t0\t10:00:00.000\t${message}\r\n`, 'utf16le')]));
  };
  setTimeout(() => write('Terminal\tMetaTrader 5 x64 build 5833 started for Sim Broker Ltd.'), 80);
  const answer = {
    authorized: `Network\t'${login}': authorized on ${server} through Access Point Sim (ping: 11.00 ms)`,
    rejected: `Network\t'${login}': authorization on ${server} failed (Invalid account)`,
    noconnection: `Network\t'${login}': authorization on ${server} failed (No connection)`,
  }[plan.log || 'authorized'];
  if (answer) setTimeout(() => write(answer), plan.delay || 300);
  if (plan.exitAfter) setTimeout(() => leave(1), plan.exitAfter);
  setInterval(() => {
    if (fs.existsSync(path.join(ctl, 'halt'))) leave(0);
    const crash = path.join(ctl, 'crash-now');
    if (fs.existsSync(crash)) { try { fs.unlinkSync(crash); } catch { /* gone */ } leave(1); }
  }, 150);
})();
