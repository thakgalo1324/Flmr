// Never show raw technical text to the user. Known problems get a plain instruction; anything
// that looks like an internal crash gets one calm fallback.
const RULES = [
  [/powershell|SIGTERM|timed out|ETIMEDOUT/i, 'The server is slow to respond. It will keep trying.'],
  [/MetaTrader5|python|monitor/i, 'The server cannot read MT5 yet. The server owner needs to run fix-everything.bat.'],
  [/ENOENT|EACCES|EPERM|EBUSY|ECONN|spawn |Traceback|\bat .+:\d+|[A-Z]:\\|Unexpected token|undefined|\bnull\b|\[object/i, 'Something went wrong on the server. Please try again.'],
];
export function friendly(message) {
  const text = String(message?.message || message || '').trim();
  if (!text) return '';
  const rule = RULES.find(([re]) => re.test(text));
  return rule ? rule[1] : text.slice(0, 220);
}
