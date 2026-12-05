import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { seedServers } from '../vps/servers.js';
import { friendly } from '../app/src/main/assets/web/js/lux/friendly.js';

test('broker server list is copied from the installed MT5 found through AppData', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'seed-'));
  const src = path.join(root, 'install'), data = path.join(root, 'private'), app = path.join(root, 'appdata');
  const home = path.join(app, 'MetaQuotes', 'Terminal', 'ABC');
  fs.mkdirSync(path.join(home, 'config'), { recursive: true });
  fs.writeFileSync(path.join(home, 'origin.txt'), Buffer.from('\uFEFF' + src, 'utf16le'));
  fs.writeFileSync(path.join(home, 'config', 'servers.dat'), 'brokers');
  assert.equal(seedServers(data, src, app), true);
  assert.equal(fs.readFileSync(path.join(data, 'config', 'servers.dat'), 'utf8'), 'brokers');
  assert.equal(seedServers(data, src, app), false);
  fs.rmSync(root, { recursive: true, force: true });
});

test('technical errors never reach the screen as raw text', () => {
  for (const raw of ['powershell.exe timed out after 10000 ms (signal SIGTERM).', "ENOENT: no such file, open 'C:\\x'", "Cannot read properties of undefined"]) {
    assert.doesNotMatch(friendly(raw), /powershell|SIGTERM|ENOENT|undefined|C:/);
  }
  assert.equal(friendly('Enter your login and server'), 'Enter your login and server');
  assert.equal(friendly(''), '');
});
