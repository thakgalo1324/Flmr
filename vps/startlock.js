// Several accounts on one small VPS must not start their MT5 terminals at the same moment: that is the
// main cause of a terminal not answering the Python bridge (IPC timeout). This is a machine-wide lock
// kept in a folder shared by all workers. Only the START-UP phase holds it; once an account is signed
// in, the lock is released and the next account may start.
import fs from 'node:fs';
import path from 'node:path';

const STALE_MS = 4 * 60 * 1000;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function alive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

function staleLock(file) {
  try {
    const stat = fs.statSync(file);
    if (Date.now() - stat.mtimeMs > STALE_MS) return true;
    const owner = JSON.parse(fs.readFileSync(file, 'utf8'));
    return !alive(Number(owner.pid));
  } catch { return true; } // unreadable or vanished: nobody holds it
}

// For the repair tool: remove a lock nobody holds any more. Returns true when one was removed.
export function clearStaleStartLock(dir) {
  const file = path.join(dir, '.start.lock');
  if (!fs.existsSync(file) || !staleLock(file)) return false;
  try { fs.unlinkSync(file); return true; } catch { return false; }
}

// Resolves with a release() function, or null when cancelled / gave up. `onWait` is called once if we had to wait.
export async function acquireStartLock(dir, { name = 'worker', isCancelled = () => false, maxWaitMs = 5 * 60 * 1000, onWait = () => {}, pollMs = 1000 } = {}) {
  const file = path.join(dir, '.start.lock');
  const began = Date.now();
  let told = false;
  try { fs.mkdirSync(dir, { recursive: true }); } catch { /* exists */ }
  for (;;) {
    if (isCancelled()) return null;
    try {
      const fd = fs.openSync(file, 'wx');
      try { fs.writeSync(fd, JSON.stringify({ pid: process.pid, name, at: Date.now() })); } finally { fs.closeSync(fd); }
      let released = false;
      const refresh = setInterval(() => { try { const now = new Date(); fs.utimesSync(file, now, now); } catch { /* released */ } }, 20000);
      refresh.unref?.();
      return () => {
        if (released) return; released = true; clearInterval(refresh);
        try { if (JSON.parse(fs.readFileSync(file, 'utf8')).pid === process.pid) fs.unlinkSync(file); } catch { /* already gone */ }
      };
    } catch (e) {
      if (e.code !== 'EEXIST') return () => {}; // cannot lock (read-only folder?): never block sign-in because of it
      if (staleLock(file)) { try { fs.unlinkSync(file); } catch { /* another worker removed it */ } continue; }
      if (!told) { told = true; onWait(); }
      // Waiting too long means something else is wrong; go ahead rather than hang forever.
      if (Date.now() - began > maxWaitMs) return () => {};
      await sleep(pollMs);
    }
  }
}

export async function withStartLock(dir, options, work) {
  const release = await acquireStartLock(dir, options);
  if (!release) return undefined;
  try { return await work(); } finally { release(); }
}
