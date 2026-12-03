# Verification record

This record describes checks run in the Manus sandbox for this source update. All account, broker and monitor data used in regression/UI tests was simulated or mocked; no real broker or VPS was contacted.

## Passed

- 25 Node.js regression tests for the GoldGrid controller, multi-user gateway and frontend/session behavior.
- 46 Python unit tests for account-verified MT5 monitoring, analytics and monitor permission/telemetry handling.
- 14 Chromium browser integration checks using a mocked signed Android API, including a delayed MT5 startup failure surfaced as a visible toast.
- 25 local Android notification/network protocol checks, including account separation, event de-duplication, signed requests and cancellation behavior.
- Android Java sources compiled with Java 17 against Android API 35.
- JavaScript module syntax checks for the changed frontend modules; Node.js syntax checks for the VPS gateway, controller and diagnostics; Python compilation checks for the Windows-side helpers.
- GoldGrid EX5 integrity check against the supplied file's SHA-256 (`c263353be12ab70a35578507a6c1db46e1e7642d16c9ead96a6607f14968c37f`).

## Not performed / release gates

- No full APK build, signed release APK, install-on-device test or Play Store submission was performed.
- No live deployment or access to the Windows VPS was available; the upgrade guide has not been executed against production data.
- No Windows MT5/demo-broker launch or trade was performed. MT5's Python bridge is Windows-specific and cannot be exercised here.
- The supplied EA is a compiled EX5 without its MQ5 source. Its inputs, internal timeframe, licensing, magic number and runtime behavior cannot be verified. The controller attaches it to an M5 chart but cannot prove the binary internally uses M5.
- Before entering real broker credentials, replace the configured HTTP endpoint with a trusted HTTPS endpoint or private VPN, rebuild the app, and restrict raw backend access. HMAC signing protects integrity, not confidentiality; see `vps/README-VPS.md`.
- Production app distribution requires the established release signing key and a deliberate signing/build pipeline; the included workflow's debug signing is not suitable for production.
