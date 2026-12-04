# Verification record

This record describes checks run in the Manus sandbox for this source update. All account, broker and monitor data used in regression/UI tests was simulated or mocked; no real broker or VPS was contacted.

## Passed

- 29 Node.js regression tests for the GoldGrid controller, multi-user gateway and frontend/session behavior, including cold-start saved-code visibility, retry retention after auth/network failures, verified-only broker-login success and explicit unverified-login errors. The suite was run with Node's experimental VM modules flag, as required by the existing frontend tests.
- 46 Python unit tests for account-verified MT5 monitoring, analytics and monitor permission/telemetry handling.
- 15 Chromium browser integration checks using a mocked signed Android API, including idle-MT5 readiness gating and a delayed startup failure surfaced as a visible toast.
- 25 local Android notification/network protocol checks, including account separation, event de-duplication, signed requests and cancellation behavior.
- Android Java sources compiled with Java 17 against Android API 35 and the locally cached Android dependencies. The compile-only generated-resource stub was updated to include the existing owl icon resource ID.
- JavaScript module syntax checks for the changed frontend modules; Node.js syntax checks for the VPS gateway, controller and diagnostics; Python compilation checks for the Windows-side helpers.
- Confirmed both foreground and trade-open notification builders use the app owl icon (`ic_logo_fg`).
- GoldGrid EX5 integrity check against the supplied file's SHA-256 (`c263353be12ab70a35578507a6c1db46e1e7642d16c9ead96a6607f14968c37f`).
- The account-save API waits up to 18 seconds for an identity-matched idle MT5 verification before returning success; this behavior is covered at the frontend response-contract level, but has not been executed against Windows MT5.
- Gateway startup now chooses one startup path for the initial `owner`, avoiding duplicate concurrent preparation of its private MT5 copy. Existing saved users are prepared once each in the normal startup loop.
- Android Connect now hydrates the persisted identity before the first screen render, and a failed code validation no longer clears saved identity on network, rate-limit or authentication responses; the user can retry without needing Android credentials re-entered after each app close. Credential/key preferences use synchronous commits, and a missing Android-keystore copy of the signing key can be derived from the saved app code.
- Saving the same broker account again reuses the verified idle MT5 process rather than stopping and restarting it. Real Windows MT5 account verification remains untested in this sandbox.

## Not performed / release gates

- No full APK build, signed release APK, install-on-device test or Play Store submission was performed.
- No live deployment or access to the Windows VPS was available; the upgrade guide has not been executed against production data.
- No Windows MT5/demo-broker launch or trade was performed. MT5's Python bridge is Windows-specific and cannot be exercised here.
- The absolute PowerShell path, `Get-Process` orphan lookup, worker-owned MT5 child-PID shutdown, and automatic idle-terminal warm-up are Windows-only changes and have not been exercised on the target VPS. Confirm these on a demo account before relying on live startup.
- The supplied EA is a compiled EX5 without its MQ5 source. Its inputs, internal timeframe, licensing, magic number and runtime behavior cannot be verified. The controller attaches it to an M5 chart but cannot prove the binary internally uses M5.
- Before entering real broker credentials, replace the configured HTTP endpoint with a trusted HTTPS endpoint or private VPN, rebuild the app, and restrict raw backend access. HMAC signing protects integrity, not confidentiality; see `vps/README-VPS.md`.
- Production app distribution requires the established release signing key and a deliberate signing/build pipeline; the included workflow's debug signing is not suitable for production.
