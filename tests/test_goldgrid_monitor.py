"""Offline tests: no Windows installation, MT5 package, or broker is contacted."""

import ctypes
import datetime as dt
import importlib.util
import json
import ntpath
import os
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch


SOURCE = Path(__file__).resolve().parents[1] / "vps" / "goldgrid-monitor.py"
SPEC = importlib.util.spec_from_file_location("goldgrid_monitor_under_test", SOURCE)
gm = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = gm
SPEC.loader.exec_module(gm)
TERMINAL = r"C:\Kanairy\users\42\MT5\terminal64.exe"
NOW = 1_800_000_000


def environment(data):
    return dict(KANAIRY_DATA=str(data), KANAIRY_MT5_PATH=TERMINAL,
                KANAIRY_LOGIN="42", KANAIRY_SERVER="Broker-Demo",
                KANAIRY_SYMBOL="XAUUSD", KANAIRY_PORTABLE="1")


def deal(ticket, position=700, **changes):
    values = dict(ticket=ticket, position_id=position, symbol="XAUUSD", entry=0,
                  type=0, volume=0.1, price=2400.5, profit=0.0, commission=-0.6,
                  swap=-0.1, fee=-0.05, reason=0, magic=987,
                  time=NOW - 10, time_msc=(NOW - 10) * 1000 + ticket % 1000)
    values.update(changes)
    return SimpleNamespace(**values)


class FakeMT5:
    def __init__(self):
        self.calls = []
        self.init_ok = True
        self.terminal = SimpleNamespace(path=ntpath.dirname(TERMINAL), connected=True,
                                        trade_allowed=True)
        self.account = SimpleNamespace(login=42, server="Broker-Demo", balance=5000,
                                       equity=5002.25, trade_mode=0, trade_allowed=True,
                                       trade_expert=True, password="DO-NOT-RECORD-THIS")
        self.tick = SimpleNamespace(bid=2400.1, ask=2400.3)
        self.positions = ()
        self.orders = ()
        self.deals = ()
        self.history_hook = None
        self.error = (-4, "No data")

    def initialize(self, *args, **kwargs):
        self.calls.append(("initialize", args, kwargs))
        return self.init_ok

    def shutdown(self):
        self.calls.append(("shutdown",))

    def terminal_info(self):
        self.calls.append(("terminal_info",))
        return self.terminal

    def account_info(self):
        self.calls.append(("account_info",))
        return self.account

    def symbol_info_tick(self, symbol):
        self.calls.append(("symbol_info_tick", symbol))
        return self.tick

    def positions_get(self, **kwargs):
        self.calls.append(("positions_get", kwargs))
        return self.positions

    def orders_get(self, **kwargs):
        self.calls.append(("orders_get", kwargs))
        return self.orders

    def history_deals_get(self, start, end):
        self.calls.append(("history_deals_get", start, end))
        if self.history_hook:
            self.history_hook()
        return self.deals

    def last_error(self):
        return self.error

    def order_send(self, *_args, **_kwargs):
        raise AssertionError("Telemetry must never submit any trade request")

    def copy_ticks_range(self, *_args, **_kwargs):
        raise AssertionError("Historical quotes must not gate actual fills")

    def count(self, method):
        return sum(call[0] == method for call in self.calls)


class FakeFunction:
    """A callable supporting ctypes' argtypes/restype assignments."""
    def __init__(self, call):
        self.call = call

    def __call__(self, *args):
        return self.call(*args)


class FakeKernel:
    def __init__(self, paths, query_denied=(), open_denied=(), snapshot_ok=True):
        self.paths = paths
        self.index = 0
        self.closed = []
        self.opened = []
        self.query_denied = query_denied
        self.open_denied = open_denied
        self.CreateToolhelp32Snapshot = FakeFunction(
            lambda *_: 100 if snapshot_ok else ctypes.c_void_p(-1).value)
        self.Process32FirstW = FakeFunction(self.first)
        self.Process32NextW = FakeFunction(self.next)
        self.OpenProcess = FakeFunction(self.open)
        self.QueryFullProcessImageNameW = FakeFunction(self.query)
        self.CloseHandle = FakeFunction(lambda handle: self.closed.append(handle) or True)

    def fill(self, pointer):
        if self.index >= len(self.paths):
            return False
        pid, path = self.paths[self.index]
        pointer._obj.th32ProcessID = pid
        pointer._obj.szExeFile = ntpath.basename(path)
        return True

    def first(self, _snapshot, pointer):
        self.index = 0
        return self.fill(pointer)

    def next(self, _snapshot, pointer):
        self.index += 1
        return self.fill(pointer)

    def open(self, access, inherit, pid):
        self.opened.append((access, inherit, pid))
        return 0 if pid in self.open_denied else 1000 + pid

    def query(self, handle, _flags, image, size):
        pid = handle - 1000
        if pid in self.query_denied:
            return False
        image.value = dict(self.paths)[pid]
        size._obj.value = len(image.value)
        return True


class ConfigurationTests(unittest.TestCase):
    def test_defaults_and_explicit_zero_magic(self):
        env = environment("unused")
        env["KANAIRY_LOGIN"] = "00042"
        config = gm.Config.from_env(env)
        self.assertEqual(config.login, "42")
        self.assertEqual(config.history_days, 30)
        self.assertIsNone(config.magic)
        self.assertEqual(config.since, 0)
        env.update(KANAIRY_MAGIC="0", KANAIRY_HISTORY_DAYS="2.5", KANAIRY_SINCE="1700000000.5")
        config = gm.Config.from_env(env)
        self.assertEqual(config.magic, 0)
        self.assertEqual(config.history_days, 2.5)
        self.assertEqual(config.since, 1700000000.5)

    def test_missing_environment_is_rejected(self):
        for key in environment("unused"):
            with self.subTest(key=key):
                env = environment("unused")
                del env[key]
                with self.assertRaises(ValueError):
                    gm.Config.from_env(env)

    def test_no_auto_discovery_relative_drive_relative_or_wrong_executable(self):
        for terminal in ("terminal64.exe", r"\MT5\terminal64.exe", "C:terminal64.exe",
                         r"C:\MT5\terminal.exe", r"C:\MT5\terminal64.exe\child"):
            with self.subTest(terminal=terminal):
                env = environment("unused")
                env["KANAIRY_MT5_PATH"] = terminal
                with self.assertRaises(ValueError):
                    gm.Config.from_env(env)
        env["KANAIRY_MT5_PATH"] = r"\\server\share\MT5\terminal64.exe"
        self.assertEqual(gm.Config.from_env(env).terminal, env["KANAIRY_MT5_PATH"])

    def test_invalid_login_portable_lookback_and_magic(self):
        invalid = {"KANAIRY_LOGIN": ("0", "-1", "+42", "1.2", "４２", " 42"),
                   "KANAIRY_PORTABLE": ("0", "true", ""),
                   "KANAIRY_HISTORY_DAYS": ("0", "-1", "nan", "inf", "bad"),
                   "KANAIRY_MAGIC": ("", "1.5", "*", "all", " 3"),
                   "KANAIRY_SINCE": ("-1", "nan", "inf", "bad")}
        for key, values in invalid.items():
            for value in values:
                with self.subTest(key=key, value=value):
                    env = environment("unused")
                    env[key] = value
                    with self.assertRaises(ValueError):
                        gm.Config.from_env(env)

    def test_path_normalization(self):
        expected = gm.normalized_windows_path(TERMINAL)
        self.assertEqual(gm.normalized_windows_path(
            "c:/KANAIRY/users/42/MT5/../MT5/terminal64.EXE"), expected)
        self.assertEqual(gm.normalized_windows_path("\\\\?\\" + TERMINAL), expected)
        self.assertEqual(gm.normalized_windows_path(r"\\?\UNC\Host\share\MT5"),
                         r"\\host\share\mt5")


class AttachTimeoutConfigTests(unittest.TestCase):
    def test_default_and_bounds_of_one_attach_attempt(self):
        env = environment("unused")
        self.assertEqual(gm.Config.from_env(env).init_timeout_ms, 20000)
        for raw, expected in (("1000", 5000), ("30000", 30000), ("999999", 120000)):
            env["KANAIRY_INIT_TIMEOUT_MS"] = raw
            self.assertEqual(gm.Config.from_env(env).init_timeout_ms, expected)
        for bad in ("", "abc", "-5", "1.5"):
            env["KANAIRY_INIT_TIMEOUT_MS"] = bad
            with self.assertRaises(ValueError):
                gm.Config.from_env(env)


class ProcessProbeTests(unittest.TestCase):
    def probe(self, kernel):
        with patch.object(gm.sys, "platform", "win32"), \
                patch.object(gm.ctypes, "WinDLL", return_value=kernel, create=True):
            return gm.terminal_is_running(TERMINAL)

    def test_full_executable_path_not_just_process_name(self):
        kernel = FakeKernel([(20, r"C:\OtherUser\MT5\terminal64.exe"),
                             (21, r"C:\Python\python.exe"),
                             (22, TERMINAL.upper().replace("\\", "/"))])
        self.assertTrue(self.probe(kernel))
        self.assertEqual(kernel.opened, [(0x1000, False, 20), (0x1000, False, 22)])
        self.assertCountEqual(kernel.closed, [1020, 1022, 100])
        self.assertIsNotNone(kernel.QueryFullProcessImageNameW.argtypes)
        self.assertIsNotNone(kernel.OpenProcess.restype)

    def test_other_terminal_or_inaccessible_image_never_authorizes_attach(self):
        cases = [FakeKernel([(20, r"D:\Other\terminal64.exe")]),
                 FakeKernel([(20, TERMINAL)], query_denied=(20,)),
                 FakeKernel([(20, TERMINAL)], open_denied=(20,)), FakeKernel([])]
        for kernel in cases:
            with self.subTest(kernel=kernel):
                self.assertFalse(self.probe(kernel))
                self.assertIn(100, kernel.closed)

    def test_process_enumeration_failure_is_fail_closed(self):
        with self.assertRaises(OSError):
            self.probe(FakeKernel([], snapshot_ok=False))

    def test_non_windows_never_guesses_a_process(self):
        with patch.object(gm.sys, "platform", "linux"):
            with self.assertRaises(RuntimeError):
                gm.terminal_is_running(TERMINAL)


class MonitorTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.data = Path(self.temp.name)
        self.config = gm.Config.from_env(environment(self.data))
        self.mt5 = FakeMT5()
        self.running = Mock(return_value=True)
        self.monitor = self.new_monitor()

    def new_monitor(self, config=None):
        return gm.Monitor(config or self.config, self.mt5, self.running, lambda: NOW)

    def rows(self):
        if not self.monitor.journal.exists():
            return []
        return [json.loads(line) for line in self.monitor.journal.read_text().splitlines()]

    def assert_no_history(self):
        self.assertEqual(self.mt5.count("history_deals_get"), 0)
        self.assertFalse(self.monitor.journal.exists())

    def test_missing_process_shutdown_and_never_initialize(self):
        self.running.return_value = False
        snapshot = self.monitor.poll()
        self.assertFalse(snapshot["up"])
        self.assertIn("not running", snapshot["err"])
        self.assertEqual(self.mt5.count("initialize"), 0)
        self.assertEqual(self.mt5.count("shutdown"), 1)
        self.assert_no_history()
        self.assertEqual(snapshot, json.loads((self.data / "monitor.json").read_text()))

    def test_failed_process_probe_shutdown_and_never_initialize(self):
        self.running.side_effect = OSError("cannot inspect processes")
        self.assertFalse(self.monitor.poll()["up"])
        self.assertEqual(self.mt5.count("initialize"), 0)
        self.assert_no_history()

    def test_attach_is_explicit_portable_and_no_credentials_or_login_call(self):
        snapshot = self.monitor.poll()
        self.assertTrue(snapshot["up"])
        self.assertEqual(self.mt5.calls[0],
                         ("initialize", (), {"path": TERMINAL, "portable": True, "timeout": 20000}))
        self.running.assert_called_once_with(TERMINAL)
        self.monitor.poll()
        self.assertEqual(self.mt5.count("initialize"), 1)
        self.assertEqual(self.mt5.count("history_deals_get"), 2)

    def test_failed_initialize_shuts_down_without_ingesting(self):
        self.mt5.init_ok = False
        snapshot = self.monitor.poll()
        self.assertFalse(snapshot["up"])
        self.assertIn("initialize failed", snapshot["err"])
        self.assertFalse(self.monitor.initialized)
        self.assertEqual(self.mt5.count("shutdown"), 1)
        self.assert_no_history()

    def test_terminal_path_login_or_server_mismatch_ingests_nothing(self):
        for field, value in (("path", r"C:\OtherUser\MT5"), ("login", 43),
                             ("server", "Broker-Live")):
            with self.subTest(field=field):
                mt5 = FakeMT5()
                target = mt5.terminal if field == "path" else mt5.account
                setattr(target, field, value)
                mt5.deals = [deal(1, reason=3)]
                monitor = gm.Monitor(self.config, mt5, self.running, lambda: NOW)
                snapshot = monitor.poll()
                self.assertFalse(snapshot["up"])
                self.assertIn("mismatch", snapshot["err"])
                self.assertIsNone(snapshot["balance"])
                self.assertIsNone(snapshot["tradeMode"])
                self.assertEqual(snapshot["pos"], [])
                self.assertEqual(mt5.count("history_deals_get"), 0)
                self.assertEqual(mt5.count("shutdown"), 1)
        self.assertFalse(self.monitor.journal.exists())

    def test_server_name_letter_case_does_not_matter(self):
        self.mt5.account.server = "BROKER-demo"
        snapshot = self.monitor.poll()
        self.assertTrue(snapshot["up"], snapshot["err"])
        self.assertEqual(snapshot["server"], "Broker-Demo")

    def test_terminal_directory_normalizes_before_matching(self):
        self.mt5.terminal.path = "c:/KANAIRY/users/42/MT5/./"
        self.assertTrue(self.monitor.poll()["up"])

    def test_idle_terminal_permission_is_separate_from_broker_permission(self):
        self.mt5.terminal.trade_allowed = False
        self.mt5.account.trade_allowed = True
        self.mt5.account.trade_expert = True
        snapshot = self.monitor.poll()
        self.assertTrue(snapshot["up"])
        self.assertTrue(snapshot["accountTradeAllowed"])
        self.assertFalse(snapshot["terminalTradeAllowed"])
        self.assertFalse(snapshot["tradeAllowed"])

    def test_missing_terminal_or_account_info_ingests_nothing(self):
        for attr in ("terminal", "account"):
            with self.subTest(attr=attr):
                mt5 = FakeMT5()
                setattr(mt5, attr, None)
                monitor = gm.Monitor(self.config, mt5, self.running, lambda: NOW)
                self.assertFalse(monitor.poll()["up"])
                self.assertEqual(mt5.count("history_deals_get"), 0)
                self.assertEqual(mt5.count("shutdown"), 1)

    def test_terminal_stop_and_restart_requires_a_new_process_check(self):
        self.mt5.deals = [deal(1, reason=3)]
        self.assertTrue(self.monitor.poll()["up"])
        self.running.return_value = False
        self.assertFalse(self.monitor.poll()["up"])
        self.assertEqual(self.mt5.count("history_deals_get"), 1)
        self.assertFalse(self.monitor.initialized)
        self.running.return_value = True
        self.assertTrue(self.monitor.poll()["up"])
        self.assertEqual(self.mt5.count("initialize"), 2)
        self.assertEqual(len(self.rows()), 1)
        self.assertEqual(self.running.call_count, 3)

    def test_disconnected_terminal_does_not_ingest(self):
        self.mt5.terminal.connected = False
        self.assertFalse(self.monitor.poll()["up"])
        self.assert_no_history()

    def test_account_switch_during_history_read_does_not_mislabel_fills(self):
        self.mt5.deals = [deal(1, reason=3)]
        self.mt5.history_hook = lambda: setattr(self.mt5.account, "login", 999)
        snapshot = self.monitor.poll()
        self.assertFalse(snapshot["up"])
        self.assertIn("mismatch", snapshot["err"])
        self.assertFalse(self.monitor.journal.exists())
        self.assertEqual(self.monitor.seen, set())

    def test_actual_account_snapshot_trade_mode_and_pending_orders(self):
        self.mt5.positions = [SimpleNamespace(ticket=9007199254740993, type=0,
                                             volume=0.2, price_open=2400, sl=2399,
                                             tp=2405, profit=2.25)]
        self.mt5.orders = [SimpleNamespace(ticket=91, type=2, volume_current=0.1,
                                          price_open=2390, sl=2380, tp=2410,
                                          magic=987, reason=3),
                           SimpleNamespace(ticket=92, type=3, volume_current=0.2,
                                           price_open=2450, sl=2460, tp=2420,
                                           magic=0, reason=0)]
        for mode in (0, 1, 2):  # demo, contest, real: report actual MT5 enum, do not infer.
            with self.subTest(mode=mode):
                self.mt5.account.trade_mode = mode
                snapshot = self.monitor.poll()
                self.assertEqual(snapshot["tradeMode"], mode)
                self.assertIs(type(snapshot["tradeMode"]), int)
        self.assertEqual(snapshot["at"], NOW)
        self.assertEqual(snapshot["login"], "42")
        self.assertEqual(snapshot["server"], "Broker-Demo")
        self.assertEqual(snapshot["symbol"], "XAUUSD")
        self.assertEqual(snapshot["balance"], 5000)
        self.assertEqual(snapshot["equity"], 5002.25)
        self.assertEqual(snapshot["bid"], 2400.1)
        self.assertEqual(snapshot["ask"], 2400.3)
        self.assertEqual(snapshot["spread"], 0.2)
        self.assertTrue(snapshot["tradeAllowed"])
        self.assertEqual(snapshot["pos"], [["9007199254740993", 0, 0.2, 2400, 2399, 2405, 2.25]])
        self.assertEqual(snapshot["orderCount"], 2)
        self.assertEqual(snapshot["expertOrderCount"], 1)
        self.assertTrue(snapshot["orders"][0]["expert"])
        self.assertFalse(snapshot["orders"][1]["expert"])
        self.assertEqual(snapshot["orders"][0]["magic"], 987)
        self.assertIn("pending", snapshot["warning"])
        self.assertEqual(snapshot["err"], "")

    def test_actual_trade_allowed_switches_do_not_block_read_only_ingestion(self):
        self.mt5.deals = [deal(1, reason=3)]
        for target, field in ((self.mt5.terminal, "trade_allowed"),
                              (self.mt5.account, "trade_allowed"),
                              (self.mt5.account, "trade_expert")):
            with self.subTest(field=field):
                setattr(target, field, False)
                snapshot = self.monitor.poll()
                self.assertTrue(snapshot["up"])
                self.assertFalse(snapshot["tradeAllowed"])
                setattr(target, field, True)
        self.assertEqual(len(self.rows()), 1)

    def test_no_quotes_market_closed_still_reports_account_and_ingests_fills(self):
        self.mt5.tick = None
        self.mt5.deals = [deal(1, reason=3)]
        snapshot = self.monitor.poll()
        self.assertTrue(snapshot["up"])
        self.assertIsNone(snapshot["bid"])
        self.assertIsNone(snapshot["ask"])
        self.assertIsNone(snapshot["spread"])
        self.assertEqual(snapshot["balance"], 5000)
        self.assertEqual(snapshot["tradeMode"], 0)
        self.assertEqual(len(self.rows()), 1)
        self.assertIn("symbol_info_tick", snapshot["err"])
        self.assertEqual(self.mt5.count("copy_ticks_range"), 0)

    def test_none_history_is_not_empty_history_and_preserves_journal(self):
        self.mt5.deals = [deal(1, reason=3)]
        self.monitor.poll()
        before = self.monitor.journal.read_bytes()
        self.mt5.deals = None
        snapshot = self.monitor.poll()
        self.assertTrue(snapshot["up"])
        self.assertEqual(snapshot["balance"], 5000)
        self.assertIn("history_deals_get failed", snapshot["err"])
        self.assertEqual(before, self.monitor.journal.read_bytes())
        self.assertEqual(self.monitor.seen, {"1"})
        self.assertEqual(self.monitor.expert_positions, {"700"})
        self.mt5.deals = [deal(1, reason=3), deal(2, entry=1, reason=5)]
        self.monitor.poll()
        self.assertEqual([r["ticket"] for r in self.rows()], ["1", "2"])
        self.assertTrue(self.rows()[1]["expert"])

    def test_position_or_order_api_error_not_reported_as_zero_pending(self):
        self.mt5.positions = None
        self.mt5.orders = None
        self.mt5.deals = [deal(1, reason=3)]
        snapshot = self.monitor.poll()
        self.assertTrue(snapshot["up"])
        self.assertIn("positions_get", snapshot["err"])
        self.assertIn("orders_get", snapshot["err"])
        self.assertIsNone(snapshot["orderCount"])
        self.assertEqual(len(self.rows()), 1)

    def test_default_lookback_and_configurable_history_are_utc(self):
        self.monitor.poll()
        call = next(c for c in self.mt5.calls if c[0] == "history_deals_get")
        self.assertEqual(call[1], dt.datetime.fromtimestamp(NOW, dt.timezone.utc) - dt.timedelta(days=30))
        self.assertEqual(call[2], dt.datetime.fromtimestamp(NOW + 1, dt.timezone.utc))
        env = environment(self.data)
        env["KANAIRY_HISTORY_DAYS"] = "2.5"
        self.mt5.calls.clear()
        self.new_monitor(gm.Config.from_env(env)).poll()
        call = next(c for c in self.mt5.calls if c[0] == "history_deals_get")
        self.assertEqual((dt.datetime.fromtimestamp(NOW, dt.timezone.utc) - call[1]).total_seconds(),
                         2.5 * 86400)

    def test_since_cutoff_bounds_history_and_excludes_pre_migration_openings(self):
        env = environment(self.data)
        env["KANAIRY_SINCE"] = str(NOW - 5)
        monitor = self.new_monitor(gm.Config.from_env(env))
        # Deliberately return extra rows outside the query interval: filter defensively.
        self.mt5.deals = [deal(1, position=100, reason=3, time_msc=(NOW - 6) * 1000),
                          deal(2, position=100, entry=1, time_msc=(NOW - 4) * 1000),
                          deal(3, position=200, reason=3, time_msc=(NOW - 5) * 1000),
                          deal(4, position=200, entry=1, time_msc=(NOW - 3) * 1000)]
        self.assertTrue(monitor.poll()["up"])
        call = next(c for c in self.mt5.calls if c[0] == "history_deals_get")
        self.assertEqual(call[1], dt.datetime.fromtimestamp(NOW - 5, dt.timezone.utc))
        self.assertEqual([r["ticket"] for r in self.rows()], ["3", "2", "4"])
        self.assertEqual([r["expert"] for r in self.rows()], [True, False, True])

    def test_old_since_uses_lookback_and_future_since_does_not_query_backwards(self):
        env = environment(self.data)
        for since in (NOW - 60 * 86400, NOW + 60):
            with self.subTest(since=since):
                self.mt5.calls.clear()
                env["KANAIRY_SINCE"] = str(since)
                monitor = self.new_monitor(gm.Config.from_env(env))
                self.assertTrue(monitor.poll()["up"])
                calls = [c for c in self.mt5.calls if c[0] == "history_deals_get"]
                if since > NOW:
                    self.assertEqual(calls, [])
                else:
                    self.assertEqual(calls[0][1], dt.datetime.fromtimestamp(NOW, dt.timezone.utc)
                                     - dt.timedelta(days=30))

    def test_since_cutoff_also_blocks_old_persisted_position_ownership(self):
        self.mt5.deals = [deal(1, reason=3)]
        self.monitor.poll()
        env = environment(self.data)
        env["KANAIRY_SINCE"] = str(NOW - 5)
        restarted = self.new_monitor(gm.Config.from_env(env))
        self.assertEqual(restarted.expert_positions, set())
        self.mt5.deals = [deal(2, entry=1, time_msc=(NOW - 1) * 1000)]
        restarted.poll()
        self.assertEqual([r["expert"] for r in self.rows()], [True, False])

    def test_changed_magic_does_not_restore_other_expert_position_ownership(self):
        self.mt5.deals = [deal(1, reason=3, magic=987)]
        self.monitor.poll()
        env = environment(self.data)
        env["KANAIRY_MAGIC"] = "456"
        restarted = self.new_monitor(gm.Config.from_env(env))
        self.assertEqual(restarted.expert_positions, set())
        self.mt5.deals = [deal(2, entry=1, reason=5, magic=0)]
        restarted.poll()
        self.assertFalse(self.rows()[-1]["expert"])

    def test_closed_history_two_pass_partial_sl_tp_manual_and_out_by(self):
        self.mt5.deals = [deal(4, entry=3, reason=0), deal(3, entry=1, reason=5),
                          deal(2, entry=1, reason=4, volume=0.03),
                          deal(1, entry=0, reason=3),
                          deal(6, position=800, entry=1, reason=0),
                          deal(5, position=800, entry=2, reason=3)]
        self.assertTrue(self.monitor.poll()["up"])
        rows = self.rows()
        self.assertEqual([r["ticket"] for r in rows], ["1", "2", "3", "4", "5", "6"])
        self.assertTrue(all(r["expert"] for r in rows))
        self.assertEqual(rows[1]["volume"], 0.03)
        self.assertEqual(rows[3]["entry"], 3)
        self.assertEqual(rows[4]["entry"], 2)
        self.assertEqual(self.mt5.positions, ())  # Attribution does not require live positions.

    def test_manual_fills_and_expert_reason_on_close_do_not_create_bot_ownership(self):
        self.mt5.deals = [deal(1, position=111, reason=0),
                          deal(2, position=111, entry=1, reason=3),
                          deal(3, position=222, reason=1),
                          deal(4, position=222, entry=3, reason=5),
                          deal(5, position=333, reason=3),
                          deal(6, position=333, reason=0),
                          deal(7, position=333, entry=1, reason=0)]
        self.monitor.poll()
        self.assertEqual([r["expert"] for r in self.rows()],
                         [False, False, False, False, True, False, True])

    def test_magic_override_including_zero_seeds_openings_and_pending_orders(self):
        env = environment(self.data)
        env["KANAIRY_MAGIC"] = "0"
        monitor = self.new_monitor(gm.Config.from_env(env))
        self.mt5.deals = [deal(1, position=111, reason=3, magic=987),
                          deal(2, position=222, reason=0, magic=0),
                          deal(3, position=222, entry=1, reason=5, magic=987),
                          deal(4, position=333, entry=1, reason=3, magic=0)]
        self.mt5.orders = [SimpleNamespace(ticket=99, type=2, volume_current=0.1,
                                          price_open=2390, sl=0, tp=0, magic=0, reason=0)]
        snapshot = monitor.poll()
        self.assertEqual([r["expert"] for r in self.rows()], [False, True, True, False])
        self.assertEqual(snapshot["expertOrderCount"], 1)
        self.assertTrue(snapshot["orders"][0]["expert"])

    def test_zero_position_does_not_attribute_unrelated_closes(self):
        self.mt5.deals = [deal(1, position=0, reason=3), deal(2, position=0, entry=1)]
        self.monitor.poll()
        self.assertEqual([r["expert"] for r in self.rows()], [True, False])
        self.assertNotIn("0", self.monitor.expert_positions)

    def test_only_symbol_executions_not_balance_credits_or_unknown_entries(self):
        self.mt5.deals = [deal(1, symbol="EURUSD", reason=3),
                          deal(2, type=2, reason=3), deal(3, entry=4, reason=3),
                          deal(4, type=1, reason=3)]
        self.monitor.poll()
        self.assertEqual([r["ticket"] for r in self.rows()], ["4"])

    def test_row_schema_milliseconds_lossless_ids_and_no_credentials(self):
        ticket = 9007199254740999
        position = 9007199254740998
        self.mt5.deals = [deal(ticket, position=position, reason=3)]
        self.monitor.poll()
        row, = self.rows()
        self.assertEqual(set(row), {"ticket", "pos", "login", "server", "symbol", "time",
                                    "entry", "type", "volume", "price", "profit", "commission",
                                    "swap", "fee", "reason", "magic", "expert"})
        self.assertEqual(row["ticket"], str(ticket))
        self.assertEqual(row["pos"], str(position))
        self.assertEqual(row["login"], "42")
        self.assertEqual(row["time"], self.mt5.deals[0].time_msc)
        self.assertEqual(row["fee"], -0.05)
        self.assertEqual(row["commission"], -0.6)
        self.assertIs(type(row["expert"]), bool)
        self.assertNotIn("DO-NOT-RECORD-THIS", self.monitor.journal.read_text())
        self.assertNotIn(TERMINAL, self.monitor.journal.read_text())

    def test_legacy_missing_millisecond_and_fee_fields_have_safe_fallbacks(self):
        record = deal(1, reason=3)
        del record.time_msc
        del record.fee
        self.mt5.deals = [record]
        self.monitor.poll()
        self.assertEqual(self.rows()[0]["time"], record.time * 1000)
        self.assertEqual(self.rows()[0]["fee"], 0)

    def test_repeated_history_and_restart_deduplicate_durable_tickets(self):
        self.mt5.deals = [deal(1, reason=3), deal(1, reason=3), deal(2, entry=1)]
        self.monitor.poll()
        before = self.monitor.journal.read_bytes()
        self.monitor.poll()
        self.assertEqual(before, self.monitor.journal.read_bytes())
        restarted = self.new_monitor()
        self.assertEqual(restarted.seen, {"1", "2"})
        restarted.poll()
        self.assertEqual(before, self.monitor.journal.read_bytes())

    def test_persisted_position_attribution_when_opening_expires_from_lookback(self):
        self.mt5.deals = [deal(1, reason=3)]
        self.monitor.poll()
        self.mt5.deals = [deal(2, entry=3, reason=0)]
        restarted = self.new_monitor()
        restarted.poll()
        self.assertEqual([r["expert"] for r in self.rows()], [True, True])

    def test_journal_dedup_is_scoped_to_login_server_and_symbol(self):
        self.mt5.deals = [deal(1, reason=3)]
        self.monitor.poll()
        original = self.rows()[0]
        for field, value in (("login", "43"), ("server", "Broker-Live"),
                             ("symbol", "EURUSD")):
            with self.subTest(field=field):
                foreign = dict(original, **{field: value})
                self.monitor.journal.write_text(json.dumps(foreign) + "\n")
                restarted = self.new_monitor()
                self.assertEqual(restarted.seen, set())
                self.assertEqual(restarted.expert_positions, set())
                restarted.poll()
                self.assertEqual(len(self.rows()), 2)

    def test_malformed_and_crash_truncated_journal_rows_are_preserved_not_checkpoints(self):
        prefix = b'not-json\nnull\n[]\n{"login":"42"}\n{"ticket":'
        self.monitor.journal.write_bytes(prefix)
        restarted = self.new_monitor()
        self.mt5.deals = [deal(1, reason=3)]
        restarted.poll()
        content = self.monitor.journal.read_bytes()
        self.assertTrue(content.startswith(prefix + b"\n"))
        row = json.loads(content.splitlines()[-1])
        self.assertEqual(row["ticket"], "1")
        self.assertEqual(self.new_monitor().seen, {"1"})

    def test_valid_last_row_without_newline_is_not_concatenated_to_next(self):
        self.mt5.deals = [deal(1, reason=3)]
        self.monitor.poll()
        self.monitor.journal.write_bytes(self.monitor.journal.read_bytes().rstrip(b"\n"))
        self.mt5.deals = [deal(1, reason=3), deal(2, entry=1)]
        self.new_monitor().poll()
        self.assertEqual([r["ticket"] for r in self.rows()], ["1", "2"])

    def test_snapshot_replace_is_atomic_and_cleans_temporary_on_failure(self):
        target = self.data / "monitor.json"
        gm.atomic_json(target, {"old": True})
        with patch.object(gm.os, "replace", side_effect=OSError("replace denied")):
            with self.assertRaises(OSError):
                gm.atomic_json(target, {"new": True})
        self.assertEqual(json.loads(target.read_text()), {"old": True})
        self.assertEqual(list(self.data.glob("*.tmp")), [])
        gm.atomic_json(target, {"new": True})
        self.assertEqual(json.loads(target.read_text()), {"new": True})


class MainTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.data = Path(self.temp.name)

    def test_main_with_import_mock_polls_at_two_seconds_handles_signal_and_shuts_down(self):
        adapter = FakeMT5()
        adapter.deals = [deal(1, reason=3)]
        handlers = {}
        waits = []

        class Event:
            stopped = False

            def set(self):
                self.stopped = True

            def is_set(self):
                return self.stopped

            def wait(self, seconds):
                waits.append(seconds)
                handlers[gm.signal.SIGTERM](gm.signal.SIGTERM, None)

        with patch.dict(os.environ, environment(self.data), clear=True), \
                patch.object(gm.importlib, "import_module", return_value=adapter) as importer, \
                patch.object(gm, "terminal_is_running", return_value=True) as probe, \
                patch.object(gm.threading, "Event", Event), \
                patch.object(gm.signal, "signal", side_effect=lambda sig, fn: handlers.update({sig: fn})), \
                patch.dict(sys.modules, {"kguard": None, "kmonitor": None}):
            self.assertEqual(gm.main(), 0)
        importer.assert_called_once_with("MetaTrader5")
        probe.assert_called_once_with(TERMINAL)
        self.assertEqual(waits, [2])
        self.assertIn(gm.signal.SIGINT, handlers)
        self.assertIn(gm.signal.SIGTERM, handlers)
        self.assertEqual(adapter.count("shutdown"), 1)
        self.assertEqual(adapter.count("history_deals_get"), 1)
        self.assertEqual(adapter.calls[0],
                         ("initialize", (), {"path": TERMINAL, "portable": True, "timeout": 20000}))
        snapshot = json.loads((self.data / "monitor.json").read_text())
        self.assertFalse(snapshot["up"])
        self.assertEqual(snapshot["err"], "Monitor stopped")
        self.assertEqual(len((self.data / "goldgrid-deals.jsonl").read_text().splitlines()), 1)

    def test_missing_package_reports_down_without_real_import(self):
        with patch.dict(os.environ, environment(self.data), clear=True), \
                patch.object(gm.signal, "signal"), \
                patch.object(gm.importlib, "import_module", side_effect=ImportError):
            self.assertEqual(gm.main(), 1)
        snapshot = json.loads((self.data / "monitor.json").read_text())
        self.assertFalse(snapshot["up"])
        self.assertIn("package unavailable", snapshot["err"])
        self.assertIn("tradeMode", snapshot)
        self.assertEqual(snapshot["login"], "42")

    def test_invalid_config_invalidates_previous_snapshot_and_does_not_import_mt5(self):
        (self.data / "monitor.json").write_text('{"up":true}')
        env = environment(self.data)
        env["KANAIRY_MT5_PATH"] = "terminal64.exe"
        with patch.dict(os.environ, env, clear=True), patch.object(gm.signal, "signal"), \
                patch.object(gm.importlib, "import_module") as importer:
            self.assertEqual(gm.main(), 1)
        importer.assert_not_called()
        snapshot = json.loads((self.data / "monitor.json").read_text())
        self.assertFalse(snapshot["up"])
        self.assertIn("absolute", snapshot["err"])


if __name__ == "__main__":
    unittest.main()
