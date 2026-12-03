// Multi-user diagnostics. --fix repairs stopped private terminals only; never kills every MT5.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readJson, provisionTerminal, requiredUrls, iniText, EA_NAME, sha256 } from './goldgrid.js';
const DIR = path.dirname(fileURLToPath(import.meta.url)), WIN = process.platform === 'win32';
const POWERSHELL = WIN ? path.join(process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe') : 'powershell';
const HOME = process.env.KANAIRY_HOME || (WIN ? path.join(process.env.ProgramData || 'C:\\ProgramData', 'Kanairy') : path.join(os.homedir(), '.kanairy'));
const FIX = process.argv.includes('--fix'), lines = [];
let failures = 0;
function say(tag, message) { const text = `${tag.padEnd(6)} ${message}`; lines.push(text); console.log(text); if (tag === 'FAIL') failures++; }
const run = (cmd, args) => new Promise(resolve => execFile(cmd, args, { timeout: 20000, windowsHide: true }, (err, out, stderr) => resolve({ ok: !err, out: String(out || ''), err: String(stderr || err?.message || '') })));
const gw = readJson(path.join(HOME, 'gateway.json')), users = readJson(path.join(HOME, 'users.json'), {});
const source = path.join(DIR, '..', 'mt5', EA_NAME + '.ex5');
say('INFO', `GoldGrid diagnostics${FIX ? ' (repair stopped terminals)' : ' (read only)'}`);
if (!gw) say('FAIL', `Gateway configuration is missing in ${HOME}. Start start-kanairy.bat once.`);
if (!fs.existsSync(source)) say('FAIL', 'Bundled GoldGridscalpingMT5.ex5 is missing.');
else say('OK', 'Original EA bundled; SHA-256 ' + sha256(fs.readFileSync(source)));
if (!WIN) say('INFO', 'This is not Windows. MT5 runtime and broker trading cannot be verified here.');
const python = await run(gw?.pythonPath || (WIN ? 'python' : 'python3'), ['-c', 'import MetaTrader5; print(MetaTrader5.__version__)']);
if (python.ok) say('OK', 'Python MetaTrader5 ' + python.out.trim());
else say(WIN ? 'FAIL' : 'INFO', 'Trade monitoring requires 64-bit Windows Python: python -m pip install -r requirements.txt');
for (const [name] of Object.entries(users)) {
  const folder = path.join(HOME, 'users', name), cfg = readJson(path.join(folder, 'config.json'));
  if (!cfg) { say('FAIL', `[${name}] worker settings missing. Restart the gateway.`); continue; }
  const terminal = cfg.mt5Path;
  let running = false, inspected = !WIN;
  if (WIN && terminal) {
    const quoted = terminal.replace(/'/g, "''");
    const result = await run(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', `(@(Get-CimInstance Win32_Process -Filter \"Name='terminal64.exe'\" | Where-Object { $_.ExecutablePath -ieq '${quoted}' })).Count`]);
    running = result.ok && Number(result.out.trim()) > 0; inspected = result.ok;
    if (!result.ok) say('FAIL', `[${name}] cannot inspect terminal processes: ${result.err}`);
  }
  if (!terminal || !fs.existsSync(terminal)) say('FAIL', `[${name}] private terminal is missing or still being copied.`);
  else say('OK', `[${name}] private MT5: ${terminal}`);
  const installed = path.join(cfg.mt5DataDir || '', 'MQL5', 'Experts', EA_NAME + '.ex5');
  const common = path.join(cfg.mt5DataDir || '', 'config', 'common.ini');
  const text = fs.existsSync(common) ? iniText(fs.readFileSync(common)) : '';
  const correctEA = fs.existsSync(source) && fs.existsSync(installed) && sha256(fs.readFileSync(source)) === sha256(fs.readFileSync(installed));
  const correctUrls = requiredUrls().every(url => text.includes(url));
  if (FIX && inspected && !running && cfg.mt5DataDir && cfg.portable === true) {
    try { provisionTerminal(cfg.mt5DataDir, path.join(DIR, '..', 'mt5')); say('FIXED', `[${name}] EA installed, old engine removed, URLs provisioned. Trading stays disabled.`); }
    catch (e) { say('FAIL', `[${name}] ${e.message}`); }
  } else {
    say(correctEA ? 'OK' : 'FAIL', `[${name}] ${correctEA ? 'GoldGrid matches the supplied binary.' : 'GoldGrid needs installation; restart gateway or use --fix while stopped.'}`);
    say(correctUrls ? 'OK' : 'FAIL', `[${name}] ${correctUrls ? 'Requested loopback URLs are configured.' : 'Loopback URLs missing. Use --fix while stopped.'}`);
    if (FIX && running) say('INFO', `[${name}] running terminal unchanged. Stop this user in the app before --fix.`);
  }
  const state = readJson(path.join(folder, 'data', 'state.json'), {});
  say(state.tf === 'M5' ? 'OK' : 'FAIL', `[${name}] timeframe: ${state.tf || 'not initialized'}; required M5.`);
  try {
    const route = '/api/status', ts = String(Date.now()), nonce = crypto.randomBytes(8).toString('hex');
    const sig = crypto.createHmac('sha256', cfg.appKey).update(`${ts}\n${nonce}\nGET\n${route}\n`).digest('hex');
    const res = await fetch(`http://127.0.0.1:${cfg.appPort}${route}`, { headers: { 'X-Ts': ts, 'X-Nonce': nonce, 'X-Sig': sig }, signal: AbortSignal.timeout(4000) });
    const st = await res.json(); if (!res.ok) throw new Error(st.error || `HTTP ${res.status}`);
    say('OK', `[${name}] API; ${st.run ? 'running' : st.starting ? 'starting' : 'stopped'}; telemetry ${st.conn ? 'connected' : 'not connected'}.`);
    if (st.err) say('INFO', `[${name}] ${st.err}`);
  } catch (e) { say('FAIL', `[${name}] worker unreachable: ${e.message}`); }
}
if (gw) {
  try {
    const res = await fetch(`http://127.0.0.1:${gw.appPort}/api/status`, { signal: AbortSignal.timeout(4000) });
    say(res.status === 401 ? 'OK' : 'FAIL', `Gateway port ${gw.appPort}: HTTP ${res.status}; expected 401 without credentials.`);
  } catch { say('FAIL', 'Gateway is not running. Start start-kanairy.bat.'); }
  if (WIN && FIX) {
    const fw = await run('netsh', ['advfirewall', 'firewall', 'add', 'rule', 'name=Kanairy-app', 'dir=in', 'action=allow', 'protocol=TCP', `localport=${gw.appPort}`]);
    say(fw.ok ? 'FIXED' : 'FAIL', fw.ok ? `Windows firewall allows app port ${gw.appPort}.` : 'Firewall repair failed; run as Administrator.');
  }
  say('INFO', 'Verify provider firewall and public HTTPS separately. Never expose worker ports or loopback endpoints.');
}
say('INFO', 'HTTPS allow-list entries do not create listeners or certificates. GoldGrid does not need the old Kanairy bridge.');
say('INFO', `${failures} unresolved check(s). No broker orders were submitted by this diagnostic.`);
fs.mkdirSync(path.join(DIR, 'data'), { recursive: true });
fs.writeFileSync(path.join(DIR, 'data', 'doctor-report.txt'), lines.join('\r\n') + '\r\n');
process.exitCode = failures ? 1 : 0;
