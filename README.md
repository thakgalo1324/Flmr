# Kanairy app — GoldGrid engine update

The existing Android app design, branding, navigation, dark/light themes and crown control are retained. The trading engine is now the supplied `GoldGridscalpingMT5.ex5`, installed separately for every user in their own portable MT5 instance and configured on an **M5 chart**. The old Kanairy EA is no longer bundled or launched, and its import/XML/signal execution APIs are disabled.

The app adds an Analytics button directly below Win rate, with actual recorded win-rate and trade-count charts. Android trade notifications use an authenticated foreground connection service. Broker credentials, journals, analytics and notification cursors remain separated by account.

## What is included

`app/` is the existing native Java Android/WebView application. `vps/` contains the Node gateway, GoldGrid controller, Windows MT5 trade monitor and account-aware diagnostics. `mt5/GoldGridscalpingMT5.ex5` is the uploaded binary, unchanged. Its SHA-256 is `c263353be12ab70a35578507a6c1db46e1e7642d16c9ead96a6607f14968c37f`.

The original `.mq5` source was not provided. This update does not decompile, recreate or alter the GoldGrid trading strategy, inputs, licensing or broker restrictions. An M5 chart does not guarantee the opaque EA internally uses M5 rather than a fixed timeframe coded by its author.

## Build and deploy

Follow [the VPS setup guide](vps/README-VPS.md). Build the Android app using the existing GitHub Actions workflow or Android Studio with Android SDK 35 and Java 17. The source retains the original signing setup; use your existing release key for an update to an already-installed app. The supplied workflow uses debug signing and is not a production signing pipeline.

**Security blocker before real-account use:** the app currently targets the original plain-HTTP VPS address. HMAC signatures prevent request forgery but do not encrypt traffic, and broker credentials are sent to the VPS. Configure a trusted HTTPS endpoint or private VPN, update `host.js`, rebuild, and restrict the raw backend port before entering real credentials. No HTTPS/VPN deployment was performed here.

No live VPS connection, broker test or signed APK build is implied by this source package. See `TESTING.md` for checks actually performed in the sandbox. Deployment requires replacing both the Android build and VPS files; updating only one side will not complete the integration.

## Controls and important limits

New account codes and existing sign-ins receive the same installed GoldGrid binary. Account creation retains the existing owner-issued-code flow (`new-code.bat`); this update does not add a new registration screen. Saving broker details or signing in does **not** start trading. Hold Start to request startup; the app shows Starting until the VPS verifies the broker connection. Tap Stop to stop only that user's MT5 terminal. Restarting a worker or VPS leaves trading stopped until the user presses Start again.

Stop does not liquidate existing positions or cancel broker-held pending orders. Such orders may still fill at the broker, and EA-managed grid/trailing logic is not running while MT5 is stopped. The separate, confirmed **Close all and stop** action cancels all pending orders and closes all positions on that broker account, including manual positions. Broker rejections are reported, not hidden.

Notifications require notification permission, network access and the foreground service to remain allowed by Android. Force-stop, OS restrictions or loss of connectivity can delay or prevent alerts. No Firebase/FCM project was supplied, so this is not guaranteed server push after a force-stop.

Analytics start from this integration/account activation, use completed position cycles rather than every partial fill, and deduct commission, swap and fees. The private terminal must be reserved for this bot; without the original source or a confirmed unique magic number, exact differentiation from another EA manually attached to the same account cannot be guaranteed. This package makes no profit or win-rate claims.
