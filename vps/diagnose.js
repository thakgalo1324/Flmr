// Turns what the server can observe (the MT5 journal, the bridge's own error text, free memory) into ONE
// plain reason and ONE decision: is it final (the person must change something) or temporary (the server
// keeps trying by itself)? Messages are written for the app's screen: no jargon, and none of the words the
// app's error filter hides (timeout, python, monitor, null ...).

export const KINDS = ['rejected', 'mismatch', 'setup', 'noconnection', 'bridge', 'lowmemory', 'updating', 'crashed', 'slow'];

const MESSAGES = {
  rejected: 'Your broker did not accept the sign-in. Check the login number, password and exact server name, then tap Save.',
  mismatch: 'MT5 connected to a different server than the one you saved. Check the exact server name, then tap Save.',
  setup: 'The server cannot read MT5 yet. The server owner needs to run fix-everything.bat once.',
  noconnection: 'MT5 could not reach your broker yet. The server keeps trying by itself.',
  bridge: 'Your broker accepted the login, but the server cannot read MT5 yet. It keeps trying by itself.',
  lowmemory: 'The server is short of memory, so MT5 starts slowly. It keeps trying by itself.',
  updating: 'MT5 is installing an update. It keeps trying by itself.',
  crashed: 'MT5 closed while starting. The server is starting it again by itself.',
  slow: 'MT5 on the server is slow to answer. It keeps trying by itself.',
};
export const FINAL_KINDS = new Set(['rejected', 'mismatch', 'setup']);
export const LOW_MEMORY_MB = 300;

export function classify({ journal = {}, monitorErr = '', freeMB = Infinity, childAlive = true } = {}) {
  const err = String(monitorErr || '');
  const failed = journal.failed || null;
  let kind = 'slow';
  if (failed && failed.kind === 'rejected') kind = 'rejected';
  else if (/package unavailable|No module named|Trade monitor unavailable|Install 64-bit Python/i.test(err)) kind = 'setup';
  else if (/login\/server mismatch/i.test(err)) kind = 'mismatch';
  else if (journal.authorized) kind = 'bridge';
  else if (failed && failed.kind === 'noconnection') kind = 'noconnection';
  else if (freeMB < LOW_MEMORY_MB || (journal.memory && journal.memory.freeMB < LOW_MEMORY_MB / 2)) kind = 'lowmemory';
  else if (journal.liveUpdate) kind = 'updating';
  else if (!childAlive) kind = 'crashed';
  return { kind, definitive: FINAL_KINDS.has(kind), message: MESSAGES[kind], reason: failed?.reason || '' };
}

// 30 s, 60 s, 2 min, 4 min, then every 5 minutes for as long as it takes.
export function retryDelay(failures, base = 30000) {
  return Math.min(base * 10, base * 2 ** Math.max(0, failures - 1));
}

// What the person sees while the server works. Plain words only.
export function phaseText({ waitingTurn = false, attempt = 1, attempts = 4, stage = 'start', journal = {} } = {}) {
  if (waitingTurn) return 'Waiting for another account to finish starting…';
  const prefix = attempt > 1 ? `Try ${attempt} of ${attempts} · ` : '';
  if (stage === 'attach' || journal.authorized) return prefix + 'Broker accepted the login. Reading your account…';
  if (stage === 'signin') return prefix + 'Signing in to your broker…';
  return prefix + 'Starting MT5…';
}
