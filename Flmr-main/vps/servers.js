// A private MT5 copy does not know broker server names without config/servers.dat, so signing in
// by login + server fails until someone searches the broker by hand. Copy the list from the
// installed MT5. It holds server addresses only, no accounts or passwords.
import fs from 'node:fs';
import path from 'node:path';

const same = p => path.resolve(String(p).replace(/\0/g, '').trim()).toLowerCase();

export function seedServers(dataDir, sourceDir, appData = process.env.APPDATA) {
  if (!dataDir || !sourceDir) return false;
  const found = [path.join(sourceDir, 'config', 'servers.dat'), path.join(sourceDir, 'Config', 'servers.dat')];
  // A normal (non-portable) install keeps its data under AppData; origin.txt names the install folder.
  const root = appData && path.join(appData, 'MetaQuotes', 'Terminal');
  try {
    for (const id of fs.readdirSync(root)) {
      try {
        const raw = fs.readFileSync(path.join(root, id, 'origin.txt'));
        const origin = raw.toString(raw[0] === 0xff ? 'utf16le' : 'utf8').replace(/^\uFEFF/, '');
        if (same(origin) === same(sourceDir)) found.push(path.join(root, id, 'config', 'servers.dat'));
      } catch { /* not a terminal folder */ }
    }
  } catch { /* no AppData */ }
  const newest = found.filter(f => fs.existsSync(f)).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
  if (!newest) return false;
  const dest = path.join(dataDir, 'config', 'servers.dat');
  if (fs.existsSync(dest) && fs.statSync(dest).mtimeMs >= fs.statSync(newest).mtimeMs) return false;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(newest, dest);
  return true;
}
