// Reads the private MT5 terminal's own journal (<terminal folder>\Logs\YYYYMMDD.log).
// The journal says plainly whether the BROKER accepted the login, even when the Python bridge is not
// answering. That lets the server tell "wrong password" from "MT5 is slow" without guessing.
import fs from 'node:fs';
import path from 'node:path';

const TAIL_BYTES = 262144;

function newestLog(dir) {
  const folder = path.join(dir, 'Logs');
  try {
    const names = fs.readdirSync(folder).filter(n => /^\d{8}\.log$/i.test(n)).sort();
    return names.length ? { name: names[names.length - 1], file: path.join(folder, names[names.length - 1]) } : null;
  } catch { return null; }
}

// MT5 writes UTF-16LE with a byte-order mark. Be lenient: also accept UTF-16 without it, and UTF-8.
function isWide(fd, size) {
  const head = Buffer.alloc(Math.min(512, size));
  fs.readSync(fd, head, 0, head.length, 0);
  if (head.length >= 2 && head[0] === 0xff && head[1] === 0xfe) return { wide: true, bom: true };
  let zeros = 0;
  for (const byte of head) if (byte === 0) zeros++;
  return { wide: head.length > 3 && zeros > head.length / 4, bom: false };
}

// Where the journal ends right now. Call this just before starting the terminal, then pass the result
// to readJournal() so only lines written by THIS launch are considered.
export function markJournal(dir) {
  const log = newestLog(dir);
  if (!log) return { name: '', size: 0 };
  try { return { name: log.name, size: fs.statSync(log.file).size }; } catch { return { name: '', size: 0 }; }
}

export function readSince(dir, mark = { name: '', size: 0 }, maxBytes = TAIL_BYTES) {
  const log = newestLog(dir);
  if (!log) return '';
  let fd;
  try {
    fd = fs.openSync(log.file, 'r');
    const size = fs.fstatSync(fd).size;
    if (!size) return '';
    const { wide, bom } = isWide(fd, size);
    let start = log.name === mark.name ? Math.min(mark.size, size) : 0;
    start = Math.max(start, size - maxBytes);
    if (wide) { if (bom) start = Math.max(2, start); start -= start % 2; } // stay on a UTF-16 character boundary
    const length = size - start;
    if (length <= 0) return '';
    const buf = Buffer.alloc(length);
    fs.readSync(fd, buf, 0, length, start);
    return buf.toString(wide ? 'utf16le' : 'utf8').replace(/﻿/g, '');
  } catch { return ''; } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch { /* closed */ } }
}

const FINAL = /invalid|disabled|password|wrong|expired|blocked|not allowed|denied|forbidden|no rights|certificate|read[- ]only/i;
const NETWORK = /no connection|time ?out|timed out|network|busy|unavailable|too many|try again|connect/i;

// Reason text after "failed (...)" -> 'rejected' (the broker said no) | 'noconnection' | 'unknown'.
export function reasonKind(reason) {
  const text = String(reason || '');
  if (NETWORK.test(text) && !/invalid|password|disabled/i.test(text)) return 'noconnection';
  if (FINAL.test(text)) return 'rejected';
  return 'unknown';
}

// Pure parser. `login` limits it to lines about our own account number.
export function parseJournal(text, login = '') {
  const out = { started: false, build: 0, authorized: null, failed: null, liveUpdate: false, updateFailed: false, memory: null, lines: 0 };
  const own = String(login || '').replace(/\D/g, '');
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    out.lines++;
    let m = /MetaTrader\s*5.*?build\s+(\d+)\s+started/i.exec(line);
    if (m) { out.started = true; out.build = Number(m[1]); continue; }
    m = /(\d+)\s*\/\s*(\d+)\s*(Gb|Mb)\s+memory/i.exec(line);
    if (m) {
      const k = /g/i.test(m[3]) ? 1024 : 1;
      out.memory = { freeMB: Math.round(Number(m[1]) * k), totalMB: Math.round(Number(m[2]) * k) };
    }
    if (/live\s*update/i.test(line)) {
      out.liveUpdate = true;
      if (/fail|error|cannot|can't|unable/i.test(line)) out.updateFailed = true;
    }
    m = /'?(\d+)'?\s*:\s*authorized on\s+(.+?)(?:\s+through\b.*)?$/i.exec(line);
    if (m && (!own || m[1] === own)) { out.authorized = { server: m[2].trim() }; out.failed = null; continue; }
    // "'123': no connection to Broker-Demo": the terminal cannot reach the broker at all (temporary).
    m = /'?(\d+)'?\s*:\s*no connection to\s+(.+?)\s*$/i.exec(line);
    if (m && (!own || m[1] === own)) { out.failed = { server: m[2].trim(), reason: 'No connection', kind: 'noconnection' }; out.authorized = null; continue; }
    m = /'?(\d+)'?\s*:\s*authorization(?: on\s+(.+?))?\s+failed\s*(?:\(([^)]*)\))?/i.exec(line);
    if (m && (!own || m[1] === own)) {
      const reason = (m[3] || '').trim();
      out.failed = { server: (m[2] || '').trim(), reason, kind: reasonKind(reason) };
      out.authorized = null;
    }
  }
  return out;
}

export function readJournal(dir, mark, login) { return parseJournal(readSince(dir, mark), login); }
