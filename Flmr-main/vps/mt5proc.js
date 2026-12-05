// Process lookup for one private terminal. Python is fast; PowerShell (slow to cold-start on a
// small VPS) is only the fallback and gets a generous timeout.
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const POWERSHELL = path.join(process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const run = (cmd, args, timeout) => new Promise((resolve, reject) =>
  execFile(cmd, args, { timeout, windowsHide: true }, (err, out) => (err ? reject(err) : resolve(String(out).trim()))));

export async function mt5Process(action, exe, python = 'python') {
  try {
    const n = Number(await run(python, [path.join(DIR, 'procs.py'), action, exe], 15000));
    if (Number.isInteger(n)) return n;
  } catch (e) { console.log('procs.py unavailable, using PowerShell:', e.message); }
  const match = `@(Get-Process -Name terminal64 -ErrorAction SilentlyContinue | Where-Object { $_.Path -ieq '${exe.replace(/'/g, "''")}' })`;
  const cmd = action === 'kill' ? `$p = ${match}; $p | Stop-Process -Force -ErrorAction Stop; $p.Count` : `${match}.Count`;
  return Number(await run(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', cmd], 45000));
}
