package com.kanairy.trader;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.WindowInsets;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import androidx.webkit.WebViewAssetLoader;

/** Hosts the bundled Kanairy interface and authorizes the read-only native trade-message receiver. */
public class MainActivity extends Activity {
    private static final String HOST = "appassets.androidplatform.net";
    private static final int NOTIFICATION_PERMISSION = 71;
    private WebView web;
    private ValueCallback<Uri[]> chooser;
    private boolean resumed;
    private boolean validatingNotifications;
    private boolean requestingNotifications;

    @Override protected void onResume() {
        super.onResume();
        resumed = true;
        refreshTradeNotifications();
    }

    @Override protected void onPause() {
        resumed = false;
        super.onPause();
    }

    /** Also called from the JS bridge only after account validation or notification opt-in. */
    void refreshTradeNotifications() {
        runOnUiThread(() -> {
            if (!resumed || isFinishing() || isDestroyed()) return;
            final SignedVpsClient.Identity identity;
            synchronized (SignedVpsClient.ACCOUNT_LOCK) {
                identity = SignedVpsClient.snapshot(this);
                if (identity == null || !TradeNotifications.enabled(this, identity)) return;
                if (TradeNotifications.verified(this, identity)) {
                    startTradeNotifications(identity);
                    return;
                }
            }
            // Migration for credentials saved before native notifications were installed.
            // A syntactically valid saveCode is not proof that the account exists.
            if (validatingNotifications) return;
            validatingNotifications = true;
            new Thread(() -> {
                boolean accepted = false;
                try {
                    SignedVpsClient.Result result = SignedVpsClient.request(identity, "GET", "/api/me", "", null);
                    if (result.status == 200 && new org.json.JSONObject(result.text).optBoolean("ok", false)) {
                        accepted = TradeNotifications.acceptValidation(this, identity);
                    }
                } catch (Exception ignored) { }
                final boolean validated = accepted;
                runOnUiThread(() -> {
                    validatingNotifications = false;
                    if (validated) refreshTradeNotifications();
                });
            }, "trade-account-validation").start();
        });
    }

    private void startTradeNotifications(SignedVpsClient.Identity identity) {
        // Caller is on the foreground Activity's main thread and holds ACCOUNT_LOCK.
        if (!resumed || !SignedVpsClient.isCurrent(this, identity)) return;
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED) {
            if (!requestingNotifications && !TradeNotifications.state(this).getBoolean("permission_requested", false)) {
                requestingNotifications = true;
                TradeNotifications.state(this).edit().putBoolean("permission_requested", true).apply();
                requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, NOTIFICATION_PERMISSION);
            }
            // Respect denial; the user can grant permission in Android's app notification settings.
            return;
        }
        if (!TradeNotifications.permitted(this)) return;
        try { startForegroundService(new Intent(this, TradeNotificationService.class)); }
        catch (RuntimeException ignored) { /* Activity may have just lost its foreground start privilege. */ }
    }

    @Override public void onRequestPermissionsResult(int request, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(request, permissions, results);
        if (request == NOTIFICATION_PERMISSION) {
            requestingNotifications = false;
            if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) refreshTradeNotifications();
        }
    }

    /** A post shared from WhatsApp (Share, then Kanairy) is parked for the page to pick up. */
    private void takeShare(Intent in) {
        try {
            if (in != null && Intent.ACTION_SEND.equals(in.getAction()) && in.getType() != null && in.getType().startsWith("text/")) {
                String t = in.getStringExtra(Intent.EXTRA_TEXT);
                if (t != null && !t.trim().isEmpty()) Bridge.pendingShare = t.length() > 4000 ? t.substring(0, 4000) : t;
            }
        } catch (Exception ignored) { }
    }

    @Override
    protected void onNewIntent(Intent in) {
        super.onNewIntent(in);
        setIntent(in);
        takeShare(in);
        if (web != null) web.evaluateJavascript("window.__shared&&window.__shared()", null);
    }

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(0xFF000000);
        root.setOnApplyWindowInsetsListener((v, ins) -> {
            Insets i = ins.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.ime());
            v.setPadding(i.left, i.top, i.right, i.bottom);
            return ins;
        });
        web = new WebView(this);
        root.addView(web, new FrameLayout.LayoutParams(-1, -1));
        setContentView(root);

        WebSettings ws = web.getSettings();
        ws.setJavaScriptEnabled(true);
        ws.setDomStorageEnabled(true);
        ws.setAllowFileAccess(false);
        ws.setSupportZoom(false);
        ws.setTextZoom(100);
        final Bridge bridge = new Bridge(this, web);
        web.addJavascriptInterface(bridge, "Android");

        final WebViewAssetLoader loader = new WebViewAssetLoader.Builder()
                .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(this)).build();
        web.setWebViewClient(new WebViewClient() {
            @Override public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest r) {
                return loader.shouldInterceptRequest(r.getUrl());
            }

            // A killed WebView process (common on 4 GB phones) would crash the app. Rebuild the screen instead.
            @Override public boolean onRenderProcessGone(WebView v, android.webkit.RenderProcessGoneDetail d) {
                runOnUiThread(() -> { if (!isFinishing()) recreate(); });
                return true;
            }

            @Override public void onPageStarted(WebView v, String url, android.graphics.Bitmap icon) {
                bridge.reset();
            }

            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                Uri u = r.getUrl();
                if (HOST.equals(u.getHost())) return false;
                try { startActivity(new Intent(Intent.ACTION_VIEW, u)); } catch (Exception ignored) { }
                return true;
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView w, ValueCallback<Uri[]> cb, FileChooserParams p) {
                if (chooser != null) chooser.onReceiveValue(null);
                chooser = cb;
                Intent i = new Intent(Intent.ACTION_GET_CONTENT);
                i.addCategory(Intent.CATEGORY_OPENABLE);
                i.setType("*/*");
                try { startActivityForResult(Intent.createChooser(i, "Choose a file"), 7); }
                catch (Exception e) { chooser = null; return false; }
                return true;
            }
        });
        takeShare(getIntent());
        web.loadUrl("https://" + HOST + "/assets/web/index.html");
    }

    @Override
    protected void onActivityResult(int req, int res, Intent data) {
        super.onActivityResult(req, res, data);
        if (req == 7 && chooser != null) {
            chooser.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(res, data));
            chooser = null;
        }
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        web.evaluateJavascript("window.__back ? window.__back() : false", v -> {
            if (!"true".equals(v)) MainActivity.super.onBackPressed();
        });
    }
}
