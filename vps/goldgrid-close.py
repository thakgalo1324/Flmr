"""Close all positions and cancel pending orders ONLY after the app's explicit Close all action.

The controller first stops the EA, starts the exact private terminal with trading robots
DISABLED, and invokes this helper. No strategy runs here. Never run this script as a test
against a real account: it submits real broker orders.
"""
import json
import os
import subprocess
import sys
import MetaTrader5 as mt5


def main():
    if len(sys.argv) != 4 or os.name != "nt":
        raise RuntimeError("A Windows private terminal path, login and server are required.")
    exe, login, server = sys.argv[1:]
    exe = os.path.normcase(os.path.abspath(exe))
    quoted = exe.replace("'", "''")
    powershell = os.path.join(os.environ.get("SystemRoot", r"C:\Windows"), "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
    check = subprocess.run([powershell, "-NoProfile", "-NonInteractive", "-Command",
                            "@(Get-Process -Name terminal64 -ErrorAction SilentlyContinue | "
                            "Where-Object { $_.Path -ieq '" + quoted + "' }).Count"],
                           capture_output=True, text=True, timeout=15, check=True)
    if int(check.stdout.strip() or "0") < 1:
        raise RuntimeError("The expected private terminal is not running. Nothing was submitted.")
    if not mt5.initialize(path=exe, portable=True, timeout=10000):
        raise RuntimeError("Cannot connect to the private terminal: " + str(mt5.last_error()))
    try:
        terminal, account = mt5.terminal_info(), mt5.account_info()
        if not terminal or os.path.normcase(os.path.abspath(terminal.path)) != os.path.dirname(exe):
            raise RuntimeError("Terminal path mismatch. Nothing was submitted.")
        if not account or str(account.login) != login or str(account.server).lower() != server.lower():
            raise RuntimeError("Broker account mismatch. Nothing was submitted.")
        errors, closed, cancelled = [], 0, 0
        orders = mt5.orders_get()
        if orders is None:
            raise RuntimeError("Cannot read pending orders: " + str(mt5.last_error()))
        for order in orders:
            result = mt5.order_send({"action": mt5.TRADE_ACTION_REMOVE, "order": order.ticket})
            if result and result.retcode == mt5.TRADE_RETCODE_DONE:
                cancelled += 1
            else:
                errors.append("Pending order %s: %s" % (order.ticket, getattr(result, "comment", mt5.last_error())))
        positions = mt5.positions_get()
        if positions is None:
            raise RuntimeError("Cannot read positions: " + str(mt5.last_error()))
        for p in positions:
            tick, symbol = mt5.symbol_info_tick(p.symbol), mt5.symbol_info(p.symbol)
            if not tick or not symbol:
                errors.append("No broker quote for position %s" % p.ticket)
                continue
            sell = p.type == mt5.POSITION_TYPE_BUY
            fill = mt5.ORDER_FILLING_FOK if symbol.filling_mode & 1 else (
                mt5.ORDER_FILLING_IOC if symbol.filling_mode & 2 else mt5.ORDER_FILLING_RETURN)
            result = mt5.order_send({"action": mt5.TRADE_ACTION_DEAL, "symbol": p.symbol,
                                     "position": p.ticket, "volume": p.volume,
                                     "type": mt5.ORDER_TYPE_SELL if sell else mt5.ORDER_TYPE_BUY,
                                     "price": tick.bid if sell else tick.ask, "deviation": 30,
                                     "type_time": mt5.ORDER_TIME_GTC, "type_filling": fill,
                                     "comment": "App close all and stop"})
            if result and result.retcode == mt5.TRADE_RETCODE_DONE:
                closed += 1
            else:
                errors.append("Position %s: %s" % (p.ticket, getattr(result, "comment", mt5.last_error())))
        remaining_positions, remaining_orders = mt5.positions_get(), mt5.orders_get()
        if remaining_positions is None or remaining_orders is None:
            errors.append("Broker could not confirm final account state.")
        elif remaining_positions or remaining_orders:
            errors.append("Some positions or pending orders remain at the broker.")
        return {"ok": not errors, "closed": closed, "cancelled": cancelled,
                "error": "; ".join(errors) if errors else ""}
    finally:
        mt5.shutdown()


if __name__ == "__main__":
    try:
        output = main()
    except Exception as exc:
        output = {"ok": False, "error": str(exc)}
    print(json.dumps(output))
