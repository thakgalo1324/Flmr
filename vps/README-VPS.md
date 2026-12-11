# GoldGrid on the existing Windows VPS

The phone controls a public Node gateway. Each of at most ten users has a private worker API, portable MT5 copy, broker credentials and trade journal under `C:\ProgramData\Kanairy`. Only the supplied GoldGrid EX5 is attached, on an M5 chart. There is no old Kanairy trading bridge or strategy evaluator in the active controller.

## Upgrade without losing accounts

1. Stop each bot from the current app, then stop the old gateway and its workers. Check the private terminals have exited. Do not run `stop-other-mt5.bat`, which is a legacy global process-management tool.
2. Back up `C:\ProgramData\Kanairy` securely. It contains account codes, signing keys and encrypted credentials; do not upload it to a public repository. Keep a copy of the old app/server release for rollback.
3. Replace the project `vps` and `mt5` folders together, keeping them side by side. Leave `C:\ProgramData\Kanairy` untouched. The original GoldGrid EX5 must exist in `mt5`.
4. Install current Node.js LTS and **64-bit Windows Python**, then run `python -m pip install -r requirements.txt` in `vps`. Set `pythonPath` in `C:\ProgramData\Kanairy\gateway.json` to the full Python executable path if `python` does not point to that installation.
5. Install MT5 on the VPS and open it once. Ensure `mt5Source` in `gateway.json` points to the directory containing `terminal64.exe`. The gateway copies program files to each user's portable directory; it does not copy a shared broker account.
6. Start `start-kanairy.bat`. Existing account codes are retained. The first fresh server creates an `owner` code; `new-code.bat` creates further accounts, up to ten. The EA and URL settings are provisioned for every private terminal automatically.
7. Install the rebuilt Android app using the same signing key as the current installation. Its existing server address is retained in `app/src/main/assets/web/js/lux/host.js`; verify that address is still yours before distributing the app. Changing the address requires rebuilding the app.

The new worker starts with trading **stopped**, even if an older release was trading. If broker credentials were already saved, it reconnects the private MT5 terminal in idle mode; a new worker does the same after the user saves credentials. A server/worker crash does not automatically resume trading.

## Connection security

Only the public gateway port, normally 8766, should be reachable by phones. Worker ports, normally 9101–9110, bind to localhost. The old port-80 trading bridge has been removed from the active controller and does not need a firewall rule.

App requests use per-user HMAC signatures with replay protection. This protects integrity but **does not encrypt traffic**. The supplied app still points to its original plain-HTTP VPS address. Before production use, configure a trusted HTTPS reverse proxy or a private VPN, update `host.js` to that endpoint, rebuild the app and restrict access to the raw backend port. No TLS certificate or provider firewall was changed in this sandbox.

Every private terminal's allow-list includes `https://127.0.1.1` through `https://127.0.1.10`, the HTTP equivalents, localhost and 127.0.0.1. Existing third-party license URLs are preserved. Provisioning happens while the terminal is stopped and before launch. Adding HTTPS URLs does not create a local HTTPS server or a trusted certificate. The compiled GoldGrid EA is not rewritten to call those addresses.

## Account and Start/Stop verification

Use a demo account first. Enter the exact broker server name (letter case does not matter) and exact symbol, including any broker suffix such as `XAUUSD.m`. Enter the broker login and password once in the app. They are stored encrypted on the VPS and reused by MT5; nobody should log in through the VPS desktop.

Saving credentials starts the private terminal and returns at once. The server then signs in **by itself**: it reads MT5's own journal to see whether the *broker* accepted the login, cross-checks the exact identity, account mode and expert-trading permission through the Python reader, and shows its real steps in the app. A refusal by the broker is confirmed once more and then reported (the person must correct the login). Anything else (slow MT5, no data from the reader, no connection to the broker, low memory, an MT5 update, MT5 closing) is retried automatically: up to four starts, then a wait that grows from 30 seconds to 5 minutes, repeated for as long as it takes. If MT5 closes or goes silent later, the server starts it again. Only one account starts MT5 at a time (a lock file in `C:\ProgramData\Kanairy\mt5`). See `TROUBLESHOOTING.md`.

The Live Start control becomes available once the account is verified. Holding Start relaunches that same private instance with GoldGrid attached to an M5 chart and automated trading enabled; the app reports Starting while MT5 confirms it. **Reconnect now** (Account tab) only asks the server to retry immediately with the saved login. Trade placement still depends on GoldGrid's strategy conditions and cannot be guaranteed within a fixed window.

Real-money accounts are allowed. Live trading is blocked only if the owner sets the environment variable `KANAIRY_ALLOW_LIVE=0` before starting the gateway. The old Kanairy inputs/guard rails are not applied to the opaque GoldGrid binary. Its own license, settings, lot size, DLL requirements and trading protections must be checked with its author. DLL imports remain disabled.

An optional author-provided preset can be placed at `mt5/GoldGridscalpingMT5.set`; it is copied into every user's Presets directory. Do not invent input names from the compiled EX5. Actual EA attachment, licensing and trading behavior still require a Windows MT5 demo test. The app's Running status confirms the managed terminal and broker telemetry, not a proprietary EA's internal readiness.

Stop disables the EA on the current user's private terminal, then reconnects MT5 in idle mode so the broker login remains ready for the next Start. Existing broker positions and pending orders remain. Pending orders can still execute at the broker, and software-managed trailing/grid exits pause while the EA is stopped. The separate confirmed Close all and stop action stops the EA, connects without attaching any expert, cancels **all** pending orders and closes **all** account positions, including manual ones; failures are surfaced in status and Activity. The controller never claims a rejected close succeeded.

## Trade notifications and analytics

Install the updated Android build, sign in with the account code and allow notifications when Android requests it. The foreground connection service polls authenticated new-trade events, persists a cursor per user and does not replay historical trades on its first connection. It posts alerts for actual opening fills, not Start presses or proposed signals. A visible ongoing connection notification is expected.

Alerts need a working connection and the Android service to remain running. Force-stop prevents delivery until the app is reopened; vendor battery restrictions can also interrupt it. No FCM credentials or native push service have been provisioned. Interrupted connections are retried with backoff; retained events support catch-up, but the queue is finite and long outages can miss older alerts.

The Windows helper connects only to the configured running private terminal and verifies account identity before reading data. It never starts MT5 by auto-discovery and never places trades. Real fills are stored in `users\NAME\data\goldgrid-deals.jsonl`. Analytics use completed position cycles, include partial closes, reversal accounting, commissions, swap and fees, and exclude incomplete/orphan position histories. Days are UTC and breakeven is separate from a win. Histories begin at this update/account activation and the helper queries a rolling 30-day recovery window; running journals are retained for longer analytics.

Trade attribution uses Expert-origin opening deals and their position IDs. Reserve each managed terminal/account for GoldGrid. Another EA manually attached to the same broker account may otherwise be indistinguishable without a confirmed unique magic number. The EX5's own internal timeframe cannot be inspected; only chart assignment to M5 is enforced here.

## Diagnostics and rollback

Run `node doctor.js` for read-only checks. Run `fix-everything.bat` as Administrator to repair missing files/URLs for **stopped** private terminals, open the app's Windows firewall port, keep Windows Defender from scanning the MT5 folders, update the Python reader package, remove half-finished MT5 update folders and stale start locks, and (optionally) close MT5 windows that are not Kanairy's own. The report also shows free memory, each terminal's MT5 build and what the broker said in the MT5 journal. The doctor now reads the actual multi-user ProgramData configuration rather than a stale single-account config. It never kills unrelated terminals or submits broker orders. Running users are reported but not modified. The worker stops its own MT5 child by PID and finds leftovers with a small Python helper (no PowerShell at runtime). The report is saved to `vps\data\doctor-report.txt`.

If the monitor is missing, install MetaTrader5 into the exact Python selected by `pythonPath`. If an account cannot be verified, check the broker server, password, VPS network and MT5 permissions. If Start is accepted but then fails, read the error in the app/worker console; it must not be treated as a successful trade. If the GoldGrid author requires a DLL or license activation, obtain a supported installation/preset rather than bypassing that requirement.

Existing scheduled startup scripts can start the gateway at Windows sign-in. MT5 is a desktop terminal; do not assume a disconnected or nonexistent Windows session is supported without testing. Do not enable insecure auto-logon merely for this update. A full reboot requires checking the interactive session and reopening the app; trading remains stopped until Start.

To roll back, stop bots and gateway, restore the previous project release and its matching Android build, and restore ProgramData from your secure backup if required. Never run old and new gateways simultaneously against the same portable terminal directories.

## Official MetaTrader references

- [WebRequest URL permissions](https://www.mql5.com/en/docs/network/webrequest)
- [MQ5 compilation, EX5 execution and shutting down trading applications](https://www.metatrader5.com/en/terminal/help/algotrading/autotrading)
