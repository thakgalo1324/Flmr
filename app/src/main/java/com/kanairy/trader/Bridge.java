package com.kanairy.trader;

import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.PowerManager;
import android.provider.Settings;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import android.widget.Toast;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import org.json.JSONArray;
import org.json.JSONObject;

/** What the Kanairy web UI can ask the phone to do. Only our own bundled pages are loaded, so only they can call this. */
final class Bridge {
    private final MainActivity act;
    private final WebView web;

    // One secret for this screen's whole life. It used to be re-made on every page start, and when that
    // callback landed after the page had already fetched its token, every later call was silently refused:
    // the code was "invalid", the server "offline", until app data was cleared.
    private final String tok = java.util.UUID.randomUUID().toString();

    Bridge(MainActivity act, WebView web) { this.act = act; this.web = web; }

    /** Kept for the page-start hook. The token is deliberately stable now. */
    void reset() { }

    @JavascriptInterface
    public String token() { return tok; }

    private synchronized boolean ok(String t) { return t != null && t.equals(tok); }

    private KanairyService svc() { return KanairyService.instance; }

    @JavascriptInterface
    public String status(String t) {
        if (!ok(t)) return "{}";
        JSONObject o = new JSONObject();
        try {
            KanairyService s = svc();
            o.put("svc", s != null);
            if (s != null) s.bot().fill(o);
            else o.put("auto", false).put("dry", Cfg.b(act, Cfg.DRY, true)).put("scalp", Cfg.b(act, Cfg.SCALP, false))
                    .put("mode", Cfg.s(act, Cfg.MODE, "lab")).put("action", "WAIT").put("mt5", false);
            PowerManager pm = (PowerManager) act.getSystemService(Context.POWER_SERVICE);
            o.put("battery", pm != null && pm.isIgnoringBatteryOptimizations(act.getPackageName()));
            JSONArray log = new JSONArray();
            for (String l : Flog.tail().split("\n")) if (!l.isEmpty()) log.put(l);
            o.put("log", log);
        } catch (Exception ignored) { }
        return o.toString();
    }

    @JavascriptInterface
    public String events(String t) { return ok(t) ? Events.json(act) : "[]"; }

    @JavascriptInterface
    public void setAuto(String t, boolean on) {
        if (!ok(t)) return;
        KanairyService s = svc();
        if (s == null) { toast("Turn on Kanairy in Accessibility first"); return; }
        s.bot().setAuto(on);
    }

    private void toast(String m) { act.runOnUiThread(() -> Toast.makeText(act, m, Toast.LENGTH_SHORT).show()); }

    private void go(Intent i) { act.runOnUiThread(() -> { try { act.startActivity(i); } catch (Exception e) { toast("Cannot open that screen"); } }); }

    private void applyScalp(boolean on) {
        String[][] pre = on
                ? new String[][]{{Cfg.THR, "3"}, {Cfg.SL_ATR, "0.8"}, {Cfg.RR, "1.2"}, {Cfg.INTERVAL, "6"}, {Cfg.MAX_OPEN, "3"}, {Cfg.MAX_DAY, "40"}, {Cfg.COOLDOWN, "0.5"}, {Cfg.HOLD_MIN, "5"}}
                : new String[][]{{Cfg.THR, "3"}, {Cfg.SL_ATR, "1.5"}, {Cfg.RR, "2"}, {Cfg.INTERVAL, "20"}, {Cfg.MAX_OPEN, "1"}, {Cfg.MAX_DAY, "20"}, {Cfg.COOLDOWN, "2"}, {Cfg.HOLD_MIN, "0"}};
        for (String[] kv : pre) Cfg.put(act, kv[0], kv[1]);
        Cfg.putB(act, Cfg.SCALP, on);
        toast(on ? "Scalp preset applied. Use a 1 minute chart." : "Normal preset applied");
    }

    @JavascriptInterface
    public void act(String t, String name) {
        if (!ok(t)) return;
        final KanairyService s = svc();
        switch (name) {
            case "scan": if (s == null) toast("Turn on Kanairy in Accessibility first"); else s.bot().requestScan(); break;
            case "debug": if (s != null) s.bot().requestDebug(); break;
            case "dump": if (s != null) s.bot().requestDump(); break;
            case "overlay": if (s != null) s.showOverlay(); else toast("Turn on Kanairy in Accessibility first"); break;
            case "teach":
                if (s == null) { toast("Turn on Kanairy in Accessibility first"); break; }
                openMt5();
                toast("Go to the MT5 chart. Tap New Order when the screen dims.");
                s.mainHandler().postDelayed(() -> s.overlay().startTeach(), 5000);
                break;
            case "mt5": openMt5(); break;
            case "a11y": go(new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)); break;
            case "appinfo": go(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + act.getPackageName()))); break;
            case "battery": go(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)); break;
            case "buy": case "sell": case "close": case "stop":
                if (s == null) { toast("Turn on Kanairy in Accessibility first"); break; }
                s.bot().manual(name);
                toast("Kanairy is on it. Open MT5 to watch.");
                openMt5();
                break;
            case "scalp_on": applyScalp(true); break;
            case "scalp_off": applyScalp(false); break;
            default: break;
        }
        if (s != null && s.overlay() != null) s.overlay().refresh();
    }

    private void openMt5() {
        Intent i = act.getPackageManager().getLaunchIntentForPackage(Mt5Driver.PKG);
        if (i == null) toast("MT5 is not installed"); else go(i);
    }

    @JavascriptInterface public String getCfg(String t, String k, String d) { return ok(t) ? Cfg.s(act, k, d) : d; }
    @JavascriptInterface public void setCfg(String t, String k, String v) { if (ok(t)) Cfg.put(act, k, v); }
    @JavascriptInterface public boolean getFlag(String t, String k, boolean d) { return ok(t) ? Cfg.b(act, k, d) : d; }

    @JavascriptInterface
    public void setFlag(String t, String k, boolean v) {
        if (!ok(t)) return;
        Cfg.putB(act, k, v);
        KanairyService s = svc();
        if (s != null && s.overlay() != null) s.overlay().refresh();
    }

    @JavascriptInterface public String getStrategy(String t) { return ok(t) ? Cfg.s(act, Cfg.STRAT, "") : ""; }
    @JavascriptInterface public void setStrategy(String t, String json) { if (ok(t)) Cfg.put(act, Cfg.STRAT, json == null ? "" : json); }

    @JavascriptInterface
    public boolean saveFile(String t, String name, String text) {
        if (!ok(t)) return false;
        return Files.saveTextAs(act, name.replaceAll("[^A-Za-z0-9._-]", "_"), text, "text/xml");
    }

    // ---------- Kanairy server on your VPS ----------

    @JavascriptInterface
    public void saveVps(String t, String url, String key) {
        if (!ok(t)) return;
        String u = url == null ? "" : url.trim();
        while (u.endsWith("/")) u = u.substring(0, u.length() - 1);
        if (!u.isEmpty() && !u.startsWith("http://") && !u.startsWith("https://")) u = "http://" + u;
        synchronized (SignedVpsClient.ACCOUNT_LOCK) {
            boolean newKey = key != null && !key.trim().isEmpty();
            if (!u.equals(Cfg.s(act, "vps_url", "")) || newKey) TradeNotifications.accountChanging(act);
            Cfg.putDurable(act, "vps_url", u);
            if (newKey) {
                Vault.put(act, "vpskey", key.trim());
                // A different app key means the saved sign-in no longer matches, so sign in again.
                Cfg.putDurable(act, "vps_user", "");
                Cfg.putDurable(act, "vps_code", "");
                Vault.put(act, "userkey", "");
            }
        }
    }

    private static String sha256hex(String in) throws Exception {
        byte[] d = java.security.MessageDigest.getInstance("SHA-256").digest(in.getBytes("UTF-8"));
        StringBuilder sb = new StringBuilder();
        for (byte x : d) sb.append(String.format("%02x", x));
        return sb.toString();
    }

    /** The key for one person is derived from the shared app key, their name and their PIN. The PIN itself is never sent or stored. */
    @JavascriptInterface
    public String deriveUserKey(String t, String name, String pin) {
        if (!ok(t)) return "";
        try { return sha256hex(Vault.get(act, "vpskey") + ":" + name.trim().toLowerCase(java.util.Locale.ROOT) + ":" + pin); } catch (Exception e) { return ""; }
    }

    @JavascriptInterface
    public void saveUser(String t, String name, String pin) {
        if (!ok(t)) return;
        String n = name == null ? "" : name.trim().toLowerCase(java.util.Locale.ROOT);
        String k = deriveUserKey(t, n, pin == null ? "" : pin);
        if (n.isEmpty() || k.isEmpty()) return;
        synchronized (SignedVpsClient.ACCOUNT_LOCK) {
            TradeNotifications.accountChanging(act);
            Cfg.putDurable(act, "vps_user", n);
            Cfg.putDurable(act, "vps_code", "");
            Vault.put(act, "userkey", k);
        }
    }

    /** One code like K7M-4QX-9TD. The app derives an id and a signing key from it. The code itself is never sent. */
    @JavascriptInterface
    public boolean saveCode(String t, String code) {
        if (!ok(t)) return false;
        String c = code == null ? "" : code.toUpperCase(java.util.Locale.ROOT).replaceAll("[^A-Z0-9]", "").replace('O', '0').replace('I', '1');
        if (!c.matches("[A-HJ-NP-Z0-9]{9}")) return false;
        try {
            String id = sha256hex("kanairy-id:" + c).substring(0, 16);
            synchronized (SignedVpsClient.ACCOUNT_LOCK) {
                TradeNotifications.accountChanging(act);
                Cfg.putDurable(act, "vps_user", id);
                Cfg.putDurable(act, "vps_code", c.substring(0, 3) + "-" + c.substring(3, 6) + "-" + c.substring(6, 9));
                Vault.put(act, "userkey", sha256hex("kanairy-key:" + c));
            }
            // Do not start notifications for a merely well-formed code. GET /api/me must validate it first.
            return true;
        } catch (Exception e) { return false; }
    }

    @JavascriptInterface
    public void clearUser(String t) {
        if (!ok(t)) return;
        synchronized (SignedVpsClient.ACCOUNT_LOCK) {
            TradeNotifications.accountChanging(act);
            Cfg.putDurable(act, "vps_user", "");
            Cfg.putDurable(act, "vps_code", "");
            Vault.put(act, "userkey", "");
        }
    }

    /** Call after successful /api/me; disabling immediately stops the receiver and removes its alerts. */
    @JavascriptInterface
    public void notifications(String t, boolean enabled) {
        if (!ok(t)) return;
        synchronized (SignedVpsClient.ACCOUNT_LOCK) {
            SignedVpsClient.Identity identity = SignedVpsClient.snapshot(act);
            if (identity == null) return;
            TradeNotifications.setEnabled(act, identity, enabled);
            if (!enabled) TradeNotifications.stopAndClear(act);
        }
        if (enabled) act.refreshTradeNotifications();
    }

    /** Text shared to Kanairy from another app (Share, then Kanairy). Handed over once. */
    static volatile String pendingShare = "";

    @JavascriptInterface
    public String takeShared(String t) {
        if (!ok(t)) return "";
        String v = pendingShare;
        pendingShare = "";
        return v == null ? "" : v;
    }

    @JavascriptInterface
    public String vpsInfo(String t) {
        if (!ok(t)) return "{}";
        try {
            boolean hasKey = !SignedVpsClient.savedKey(act).isEmpty();
            return new JSONObject().put("url", Cfg.s(act, "vps_url", "")).put("hasKey", hasKey)
                .put("user", hasKey ? Cfg.s(act, "vps_code", "") : "").toString();
        } catch (Exception e) { return "{}"; }
    }

    /** Signed request to the Kanairy server. The key is never sent, only a one-time HMAC signature. */
    @JavascriptInterface
    public void vps(String t, final int id, final String method, final String path, final String body) {
        if (!ok(t)) { web.post(() -> web.evaluateJavascript("window.__vpsCb(" + id + ",0,'')", null)); return; }
        final SignedVpsClient.Identity identity = SignedVpsClient.snapshot(act);
        new Thread(() -> {
            int status = 0;
            String text = "";
            try {
                SignedVpsClient.Result response = SignedVpsClient.request(identity, method, path, body, null);
                synchronized (SignedVpsClient.ACCOUNT_LOCK) {
                    if (!SignedVpsClient.isCurrent(act, identity)) throw new IllegalStateException("account changed");
                    status = response.status;
                    text = response.text;
                    if ("GET".equals(method) && "/api/me".equals(path) && status == 200
                            && new JSONObject(text).optBoolean("ok", false)) {
                        if (TradeNotifications.acceptValidation(act, identity)) act.refreshTradeNotifications();
                    }
                }
            } catch (Exception e) {
                status = 0;
                text = String.valueOf(e.getMessage());
            }
            final int st = status;
            final String tx = text;
            web.post(() -> {
                if (!ok(t)) return;
                synchronized (SignedVpsClient.ACCOUNT_LOCK) {
                    boolean current = SignedVpsClient.isCurrent(act, identity);
                    web.evaluateJavascript("window.__vpsCb(" + id + "," + (current ? st : 0) + ","
                            + JSONObject.quote(current ? tx : "account changed") + ")", null);
                }
            });
        }, "vps-bridge").start();
    }

    @JavascriptInterface
    public void http(String t, final int id, final String url) {
        if (!ok(t)) return;
        new Thread(() -> {
            int status = 0;
            String body = "";
            try {
                if (!url.startsWith("https://")) throw new IllegalArgumentException("https only");
                HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
                c.setConnectTimeout(12000);
                c.setReadTimeout(20000);
                c.setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 Chrome/124.0 Mobile Safari/537.36");
                c.setRequestProperty("Accept", "application/json,text/xml,application/xml,text/html;q=0.9,*/*;q=0.8");
                status = c.getResponseCode();
                InputStream in = status < 400 ? c.getInputStream() : c.getErrorStream();
                if (in != null) {
                    ByteArrayOutputStream bo = new ByteArrayOutputStream();
                    byte[] buf = new byte[8192];
                    int n, total = 0;
                    while ((n = in.read(buf)) > 0 && total < 3_000_000) { bo.write(buf, 0, n); total += n; }
                    body = bo.toString("UTF-8");
                }
            } catch (Exception e) {
                status = 0;
            }
            final int st = status;
            final String b = body;
            web.post(() -> web.evaluateJavascript("window.__http(" + id + "," + st + "," + JSONObject.quote(b) + ")", null));
        }).start();
    }
}
