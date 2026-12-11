"""Read-only telemetry for an already-running, explicitly selected portable MT5.

Required environment: KANAIRY_DATA (worker data directory), KANAIRY_MT5_PATH
(absolute terminal64.exe), KANAIRY_LOGIN, KANAIRY_SERVER, KANAIRY_SYMBOL and
KANAIRY_PORTABLE=1. Optional: KANAIRY_HISTORY_DAYS (positive, default 30) and
KANAIRY_MAGIC (integer opening-deal attribution override), KANAIRY_SINCE
(nonnegative UNIX seconds, default 0; migration/account-change cutoff).

Every two seconds monitor.json is atomically replaced; goldgrid-deals.jsonl is
append-only. All BUY/SELL executions for the configured symbol are journaled,
including manual executions with expert=false. Expert openings (IN or INOUT)
seed position attribution; their OUT, INOUT and OUT_BY executions remain
attributable even when closed manually or by SL/TP. Default attribution proves
EA origin, not which EA: other EAs on this symbol require a known magic override.
Snapshots show ALL positions/pending orders on the symbol, not just EA activity.
No quotes are needed for history ingestion. No strategy/guard code is imported.
Pre-cutoff openings cannot seed attribution, including from an existing journal.
"""

import ctypes
import datetime as dt
import importlib
import json
import math
import ntpath
import os
from pathlib import Path
import re
import signal
import sys
import tempfile
import threading
import time
from dataclasses import dataclass


POLL_SECONDS = 2
UTC = dt.timezone.utc
BUY_SELL = (0, 1)
OPEN_ENTRIES = (0, 2)  # DEAL_ENTRY_IN, DEAL_ENTRY_INOUT
CLOSE_ENTRIES = (1, 2, 3)  # OUT, INOUT, OUT_BY
EXPERT_REASON = 3  # DEAL_REASON_EXPERT


def normalized_windows_path(value):
    """Case/separator/dot normalization, including Win32 extended path prefixes."""
    value = str(value).replace("/", "\\")
    if value.lower().startswith("\\\\?\\unc\\"):
        value = "\\\\" + value[8:]
    elif value.startswith("\\\\?\\"):
        value = value[4:]
    return ntpath.normcase(ntpath.normpath(value))


@dataclass(frozen=True)
class Config:
    data: Path
    terminal: str
    login: str
    server: str
    symbol: str
    history_days: float = 30
    magic: object = None
    since: float = 0
    init_timeout_ms: int = 20000

    @classmethod
    def from_env(cls, env=None):
        env = os.environ if env is None else env
        required = ("KANAIRY_DATA", "KANAIRY_MT5_PATH", "KANAIRY_LOGIN",
                    "KANAIRY_SERVER", "KANAIRY_SYMBOL")
        if any(not env.get(key, "").strip() for key in required):
            raise ValueError("Missing required GoldGrid monitor environment")
        terminal = env["KANAIRY_MT5_PATH"]
        normalized = normalized_windows_path(terminal)
        drive, tail = ntpath.splitdrive(normalized)
        if (not drive or not tail.startswith("\\") or
                ntpath.basename(normalized) != "terminal64.exe"):
            raise ValueError("KANAIRY_MT5_PATH must be an absolute terminal64.exe path")
        if env.get("KANAIRY_PORTABLE") != "1":
            raise ValueError("KANAIRY_PORTABLE must be 1")
        login = env["KANAIRY_LOGIN"]
        if not re.fullmatch(r"[0-9]+", login) or int(login) <= 0:
            raise ValueError("KANAIRY_LOGIN must be a positive numeric string")
        days = float(env.get("KANAIRY_HISTORY_DAYS", "30"))
        if not math.isfinite(days) or days <= 0:
            raise ValueError("KANAIRY_HISTORY_DAYS must be positive and finite")
        raw_magic = env.get("KANAIRY_MAGIC")
        if raw_magic is not None and not re.fullmatch(r"[+-]?[0-9]+", raw_magic):
            raise ValueError("KANAIRY_MAGIC must be an explicit integer")
        since = float(env.get("KANAIRY_SINCE", "0"))
        if not math.isfinite(since) or since < 0:
            raise ValueError("KANAIRY_SINCE must be nonnegative finite UNIX seconds")
        # How long ONE attach attempt may wait for the terminal. Short attempts that repeat every
        # poll recover from a slow start much sooner than one long blocking wait.
        raw_timeout = env.get("KANAIRY_INIT_TIMEOUT_MS", "20000")
        if not re.fullmatch(r"[0-9]+", raw_timeout):
            raise ValueError("KANAIRY_INIT_TIMEOUT_MS must be whole milliseconds")
        init_timeout = min(120000, max(5000, int(raw_timeout)))
        return cls(Path(env["KANAIRY_DATA"]), terminal, str(int(login)),
                   env["KANAIRY_SERVER"], env["KANAIRY_SYMBOL"], days,
                   None if raw_magic is None else int(raw_magic), since, init_timeout)


def terminal_is_running(terminal):
    """Fail closed: enumerate Windows processes and compare their full exe paths.

    An identically named terminal in another worker's directory is NOT enough.
    The check is performed before every initialize; MT5 must not discover or
    intentionally start a stopped terminal. As with any process probe, a process
    can exit between this check and the subsequent API call.
    """
    if sys.platform != "win32":
        raise RuntimeError("MT5 process verification requires Windows")
    from ctypes import wintypes

    class PROCESSENTRY32W(ctypes.Structure):
        _fields_ = [("dwSize", wintypes.DWORD), ("cntUsage", wintypes.DWORD),
                    ("th32ProcessID", wintypes.DWORD),
                    ("th32DefaultHeapID", ctypes.c_size_t),
                    ("th32ModuleID", wintypes.DWORD), ("cntThreads", wintypes.DWORD),
                    ("th32ParentProcessID", wintypes.DWORD),
                    ("pcPriClassBase", wintypes.LONG), ("dwFlags", wintypes.DWORD),
                    ("szExeFile", wintypes.WCHAR * 260)]

    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.CreateToolhelp32Snapshot.argtypes = [wintypes.DWORD, wintypes.DWORD]
    kernel.CreateToolhelp32Snapshot.restype = wintypes.HANDLE
    kernel.Process32FirstW.argtypes = [wintypes.HANDLE, ctypes.POINTER(PROCESSENTRY32W)]
    kernel.Process32FirstW.restype = wintypes.BOOL
    kernel.Process32NextW.argtypes = kernel.Process32FirstW.argtypes
    kernel.Process32NextW.restype = wintypes.BOOL
    kernel.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    kernel.OpenProcess.restype = wintypes.HANDLE
    kernel.QueryFullProcessImageNameW.argtypes = [wintypes.HANDLE, wintypes.DWORD,
                                                 wintypes.LPWSTR,
                                                 ctypes.POINTER(wintypes.DWORD)]
    kernel.QueryFullProcessImageNameW.restype = wintypes.BOOL
    kernel.CloseHandle.argtypes = [wintypes.HANDLE]
    kernel.CloseHandle.restype = wintypes.BOOL
    snapshot = kernel.CreateToolhelp32Snapshot(0x00000002, 0)  # TH32CS_SNAPPROCESS
    if snapshot == ctypes.c_void_p(-1).value or not snapshot:
        raise OSError("Cannot enumerate MT5 processes")
    expected = normalized_windows_path(terminal)
    try:
        entry = PROCESSENTRY32W()
        entry.dwSize = ctypes.sizeof(entry)
        found = kernel.Process32FirstW(snapshot, ctypes.byref(entry))
        while found:
            if entry.szExeFile.lower() == "terminal64.exe":
                handle = kernel.OpenProcess(0x1000, False, entry.th32ProcessID)
                if handle:
                    try:
                        size = wintypes.DWORD(32768)
                        image = ctypes.create_unicode_buffer(size.value)
                        if (kernel.QueryFullProcessImageNameW(handle, 0, image,
                                                             ctypes.byref(size)) and
                                normalized_windows_path(image.value) == expected):
                            return True
                    finally:
                        kernel.CloseHandle(handle)
            found = kernel.Process32NextW(snapshot, ctypes.byref(entry))
        return False
    finally:
        kernel.CloseHandle(snapshot)


def atomic_json(path, value):
    """Same-directory temporary + replace; readers never see partial JSON."""
    fd, tmp = tempfile.mkstemp(prefix=path.name + ".", suffix=".tmp", dir=path.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as stream:
            json.dump(value, stream, allow_nan=False, separators=(",", ":"))
            stream.write("\n")
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(tmp, path)
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)


class IdentityError(RuntimeError):
    pass


def empty_snapshot(at, config=None):
    return dict(up=False, at=at, err="", login=config.login if config else None,
                server=config.server if config else "", symbol=config.symbol if config else "",
                bid=None, ask=None, balance=None, equity=None, spread=None,
                tradeMode=None, tradeAllowed=False, accountTradeAllowed=False,
                terminalTradeAllowed=False, pos=[], orders=[],
                orderCount=None, expertOrderCount=None, warning="")


class Monitor:
    def __init__(self, config, adapter, process_checker=None, clock=None):
        self.config = config
        self.mt5 = adapter
        self.process_checker = process_checker or terminal_is_running
        self.clock = clock or time.time
        self.initialized = False
        self.config.data.mkdir(parents=True, exist_ok=True)
        self.journal = config.data / "goldgrid-deals.jsonl"
        self.seen = set()
        self.expert_positions = set()
        self.needs_newline = False
        self.load_journal()

    def load_journal(self):
        """Scope dedup/attribution to account+server+symbol, never ticket alone."""
        self.seen.clear()
        self.expert_positions.clear()
        self.needs_newline = False
        try:
            with self.journal.open("rb") as stream:
                for line in stream:
                    self.needs_newline = not line.endswith(b"\n")
                    try:
                        row = json.loads(line)
                        if not isinstance(row, dict):
                            continue
                        if (str(row.get("login")) != self.config.login or
                                row.get("server") != self.config.server or
                                row.get("symbol") != self.config.symbol):
                            continue
                        ticket = str(int(row["ticket"]))
                        position = str(int(row["pos"]))
                        self.seen.add(ticket)
                        matches = (int(row.get("magic", 0)) == self.config.magic
                                   if self.config.magic is not None else
                                   int(row.get("reason", -1)) == EXPERT_REASON)
                        if (position != "0" and int(row.get("entry", -1)) in OPEN_ENTRIES
                                and int(row.get("time", 0)) >= self.config.since * 1000
                                and matches):
                            self.expert_positions.add(position)
                    except (ValueError, TypeError, KeyError, UnicodeDecodeError):
                        continue  # A malformed/crash-truncated row is not a checkpoint.
        except FileNotFoundError:
            pass

    def shutdown(self):
        try:
            self.mt5.shutdown()
        finally:
            self.initialized = False

    def base_snapshot(self, at):
        return empty_snapshot(at, self.config)

    def api_error(self, method):
        # Never serialize account objects, connection settings, or environment.
        return "%s failed: %s" % (method, self.mt5.last_error())

    def identity(self):
        terminal = self.mt5.terminal_info()
        if terminal is None:
            raise IdentityError(self.api_error("terminal_info"))
        expected = ntpath.dirname(normalized_windows_path(self.config.terminal))
        if normalized_windows_path(getattr(terminal, "path", "")) != expected:
            raise IdentityError("MT5 terminal path mismatch")
        account = self.mt5.account_info()
        if account is None:
            raise IdentityError(self.api_error("account_info"))
        # Broker server names are not case sensitive: "justmarkets-demo" and "JustMarkets-Demo" are the same server.
        if (str(getattr(account, "login", "")) != self.config.login or
                str(getattr(account, "server", "")).strip().casefold() != self.config.server.strip().casefold()):
            raise IdentityError("MT5 account login/server mismatch")
        return terminal, account

    def opening_is_expert(self, deal):
        if int(deal.entry) not in OPEN_ENTRIES:
            return False
        if self.config.magic is not None:
            return int(getattr(deal, "magic", 0)) == self.config.magic
        return int(getattr(deal, "reason", -1)) == EXPERT_REASON

    def ingest(self, deals):
        """Two passes over full history, not just live positions or unseen deals."""
        deals = [d for d in deals if d.symbol == self.config.symbol and
                 int(d.type) in BUY_SELL and int(d.entry) in (0, 1, 2, 3) and
                 self.deal_time(d) >= self.config.since * 1000]
        attributed = set(self.expert_positions)
        for deal in deals:
            if deal.position_id and self.opening_is_expert(deal):
                attributed.add(str(deal.position_id))
        rows = []
        pending = set(self.seen)
        for deal in sorted(deals, key=lambda d: (self.deal_time(d), int(d.ticket))):
            ticket, position = str(deal.ticket), str(deal.position_id)
            if ticket in pending:
                continue
            expert = (self.opening_is_expert(deal) or
                      (int(deal.entry) in CLOSE_ENTRIES and position in attributed))
            rows.append(dict(ticket=ticket, pos=position, login=self.config.login,
                             server=self.config.server, symbol=deal.symbol,
                             time=self.deal_time(deal), entry=int(deal.entry),
                             type=int(deal.type), volume=float(deal.volume),
                             price=float(deal.price), profit=float(deal.profit),
                             commission=float(deal.commission), swap=float(deal.swap),
                             fee=float(getattr(deal, "fee", 0)),
                             reason=int(getattr(deal, "reason", 0)),
                             magic=int(getattr(deal, "magic", 0)), expert=bool(expert)))
            pending.add(ticket)
        # Serialize first: a malformed API value must not leave a partial batch.
        payload = b"".join((json.dumps(row, allow_nan=False, separators=(",", ":")) +
                            "\n").encode("utf-8") for row in rows)
        if payload:
            try:
                with self.journal.open("ab") as stream:
                    if self.needs_newline:
                        stream.write(b"\n")
                    stream.write(payload)
                    stream.flush()
                    os.fsync(stream.fileno())
            except OSError:
                # A short/failed write may still have persisted complete lines.
                self.load_journal()
                raise
            self.needs_newline = False
            self.seen = pending
        self.expert_positions = attributed
        return len(rows)

    @staticmethod
    def deal_time(deal):
        return int(getattr(deal, "time_msc", 0) or int(deal.time) * 1000)

    def poll(self):
        at = self.clock()
        snapshot = self.base_snapshot(at)
        try:
            # Check on EVERY poll, including reconnects. No initialize() discovery.
            if not self.process_checker(self.config.terminal):
                raise IdentityError("Configured MT5 terminal is not running")
            if not self.initialized:
                if not self.mt5.initialize(path=self.config.terminal, portable=True,
                                           timeout=self.config.init_timeout_ms):
                    raise IdentityError(self.api_error("initialize"))
                self.initialized = True
            terminal, account = self.identity()
            if not getattr(terminal, "connected", True):
                raise IdentityError("MT5 terminal is disconnected")
            snapshot.update(up=True, balance=float(account.balance),
                            equity=float(account.equity),
                            tradeMode=int(account.trade_mode),
                            accountTradeAllowed=bool(getattr(account, "trade_allowed", False) and
                                                     getattr(account, "trade_expert", True)),
                            terminalTradeAllowed=bool(getattr(terminal, "trade_allowed", False)),
                            tradeAllowed=bool(getattr(terminal, "trade_allowed", False) and
                                              getattr(account, "trade_allowed", False) and
                                              getattr(account, "trade_expert", True)))
            errors = []
            tick = self.mt5.symbol_info_tick(self.config.symbol)
            if tick is not None:
                snapshot.update(bid=float(tick.bid), ask=float(tick.ask),
                                spread=round(float(tick.ask) - float(tick.bid), 10))
            else:
                errors.append(self.api_error("symbol_info_tick"))
            positions = self.mt5.positions_get(symbol=self.config.symbol)
            if positions is None:
                errors.append(self.api_error("positions_get"))
            else:
                snapshot["pos"] = [[str(p.ticket), int(p.type), float(p.volume),
                                    float(p.price_open), float(p.sl), float(p.tp),
                                    float(p.profit)] for p in positions]
            orders = self.mt5.orders_get(symbol=self.config.symbol)
            if orders is None:
                errors.append(self.api_error("orders_get"))
            else:
                snapshot["orders"] = [dict(ticket=str(o.ticket), type=int(o.type),
                                           volume=float(o.volume_current),
                                           price=float(o.price_open), sl=float(o.sl),
                                           tp=float(o.tp), magic=int(getattr(o, "magic", 0)),
                                           reason=int(getattr(o, "reason", -1)),
                                           expert=(int(getattr(o, "magic", 0)) == self.config.magic
                                                   if self.config.magic is not None else
                                                   int(getattr(o, "reason", -1)) == EXPERT_REASON))
                                      for o in orders]
                snapshot["orderCount"] = len(orders)
                snapshot["expertOrderCount"] = sum(o["expert"] for o in snapshot["orders"])
                if orders:
                    snapshot["warning"] = ("%d pending order(s) on %s; not necessarily "
                                           "GoldGrid orders" % (len(orders), self.config.symbol))
            start = dt.datetime.fromtimestamp(max(at - self.config.history_days * 86400,
                                                 self.config.since), UTC)
            end = dt.datetime.fromtimestamp(at + 1, UTC)
            deals = self.mt5.history_deals_get(start, end) if start < end else ()
            history_error = self.api_error("history_deals_get") if deals is None else None
            # A switch during the reads must not label another account's history.
            self.identity()
            if deals is None:
                errors.append(history_error)
            else:
                self.ingest(deals)
            snapshot["err"] = "; ".join(errors)
        except Exception as exc:
            # Drop account values on identity/API exceptions; never publish stale data.
            snapshot = self.base_snapshot(at)
            snapshot["err"] = "%s: %s" % (type(exc).__name__, exc)
            try:
                self.shutdown()
            except Exception:
                pass
        atomic_json(self.config.data / "monitor.json", snapshot)
        return snapshot


def main():
    stop = threading.Event()
    for name in ("SIGINT", "SIGTERM", "SIGBREAK"):
        if hasattr(signal, name):
            signal.signal(getattr(signal, name), lambda *_: stop.set())
    monitor = None
    config = None
    final_error = "Monitor stopped"
    try:
        config = Config.from_env()
        config.data.mkdir(parents=True, exist_ok=True)
        try:
            adapter = importlib.import_module("MetaTrader5")
        except ImportError:
            snapshot = empty_snapshot(time.time(), config)
            snapshot["err"] = "MetaTrader5 Python package unavailable"
            atomic_json(config.data / "monitor.json", snapshot)
            return 1
        monitor = Monitor(config, adapter)
        while not stop.is_set():
            monitor.poll()
            stop.wait(POLL_SECONDS)
        return 0
    except Exception as exc:
        # Configuration/startup failures must also invalidate an old up snapshot.
        final_error = "%s: %s" % (type(exc).__name__, exc)
        data = os.environ.get("KANAIRY_DATA")
        if data:
            path = Path(data)
            path.mkdir(parents=True, exist_ok=True)
            snapshot = empty_snapshot(time.time(), config)
            snapshot["err"] = final_error
            atomic_json(path / "monitor.json", snapshot)
        return 1
    finally:
        if monitor is not None:
            try:
                monitor.shutdown()
            finally:
                snapshot = monitor.base_snapshot(time.time())
                snapshot["err"] = final_error
                atomic_json(monitor.config.data / "monitor.json", snapshot)


if __name__ == "__main__":
    sys.exit(main())
