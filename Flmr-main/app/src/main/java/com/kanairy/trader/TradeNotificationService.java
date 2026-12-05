package com.kanairy.trader;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import java.util.Locale;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import org.json.JSONObject;

/**
 * Receives remote trade messages, never executes orders. The ONLY network operation here is
 * a signed GET /api/events?after=... . The VPS must return {ok:true,events:[],cursor:N} for
 * after=latest, without history. On first use we persist that baseline without alerting;
 * later requests use the durable per-identity cursor, including after offline/restart.
 *
 * This is best-effort polling, not FCM push: force-stop, Android's Stop action, OEM process
 * killing, Doze/network suspension or a reboot can interrupt delivery. Reopen Kanairy to
 * reconnect and catch up to events still retained by the VPS. No battery exemption,
 * boot receiver, exact alarm, wake lock, or automatic trade operation is used.
 */
public final class TradeNotificationService extends Service {
    private static final String CONNECTION_CHANNEL = "trade_connection_v1";
    private static final String TRADE_CHANNEL = "trade_opens_v1";
    private static final String ACTION_STOP = "com.kanairy.trader.STOP_TRADE_NOTIFICATIONS";
    private static final int CONNECTION_ID = 7101;
    private static final int TRADE_ID = 7102;
    private static volatile TradeNotificationService active;

    private ScheduledExecutorService worker;
    private ScheduledFuture<?> scheduled;
    private volatile SignedVpsClient.Cancellation cancellation;
    private SignedVpsClient.Identity owner;
    private long retryAfter;
    private long backoff = 5000;
    private String connectionText = "Listening for trade messages from your VPS";

    static void cancelActiveRequest() {
        TradeNotificationService service = active;
        if (service != null) {
            SignedVpsClient.Cancellation request = service.cancellation;
            if (request != null) request.cancel();
        }
    }

    @Override public void onCreate() {
        super.onCreate();
        active = this;
        NotificationManager manager = getSystemService(NotificationManager.class);
        NotificationChannel connection = new NotificationChannel(CONNECTION_CHANNEL,
                "Trade message connection", NotificationManager.IMPORTANCE_LOW);
        connection.setDescription("Ongoing connection receiving your private VPS trade messages. Does not place trades.");
        connection.setShowBadge(false);
        connection.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);
        NotificationChannel trades = new NotificationChannel(TRADE_CHANNEL,
                "New trades", NotificationManager.IMPORTANCE_DEFAULT);
        trades.setDescription("Alerts when a real trade opens on your connected account.");
        trades.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);
        manager.createNotificationChannel(connection);
        manager.createNotificationChannel(trades);
        worker = Executors.newSingleThreadScheduledExecutor(r -> new Thread(r, "trade-message-poller"));
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        synchronized (SignedVpsClient.ACCOUNT_LOCK) {
            SignedVpsClient.Identity identity = SignedVpsClient.snapshot(this);
            if (intent != null && ACTION_STOP.equals(intent.getAction())) {
                // An old notification's action must not disable a newly signed-in account.
                if (identity != null && (identity.storageKey + ":" + identity.session)
                        .equals(intent.getStringExtra("account"))) {
                    TradeNotifications.setEnabled(this, identity, false);
                    TradeNotifications.stopAndClear(this);
                    stopForeground(STOP_FOREGROUND_REMOVE);
                    stopSelf();
                    return START_NOT_STICKY;
                }
            }
            if (identity == null || !TradeNotifications.verified(this, identity)
                    || !TradeNotifications.enabled(this, identity) || !TradeNotifications.permitted(this)) {
                stopForeground(STOP_FOREGROUND_REMOVE);
                stopSelf();
                return START_NOT_STICKY;
            }
            try {
                Notification ongoing = connectionNotification(identity, connectionText);
                if (Build.VERSION.SDK_INT >= 34) {
                    startForeground(CONNECTION_ID, ongoing, ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING);
                } else {
                    startForeground(CONNECTION_ID, ongoing);
                }
            } catch (RuntimeException failure) {
                // Android may reject a start if the Activity stopped being foreground in the meantime.
                stopSelf();
                return START_NOT_STICKY;
            }
            if (owner == null || !owner.sameSession(identity)) {
                cancelActiveRequest();
                if (scheduled != null) scheduled.cancel(true);
                owner = identity;
                retryAfter = 0;
                backoff = 5000;
                SignedVpsClient.Identity captured = identity;
                scheduled = worker.scheduleWithFixedDelay(() -> poll(captured), 0, 5, TimeUnit.SECONDS);
            }
            return START_STICKY; // OS restart is best effort, never a guarantee.
        }
    }

    private PendingIntent openApp() {
        Intent intent = new Intent(this, MainActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        return PendingIntent.getActivity(this, 0, intent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private Notification connectionNotification(SignedVpsClient.Identity identity, String text) {
        Intent stop = new Intent(this, TradeNotificationService.class).setAction(ACTION_STOP)
                .setData(android.net.Uri.parse("kanairy://notifications/" + identity.storageKey + "/" + identity.session))
                .putExtra("account", identity.storageKey + ":" + identity.session);
        PendingIntent stopAction = PendingIntent.getService(this, 1, stop,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder builder = new Notification.Builder(this, CONNECTION_CHANNEL)
                .setSmallIcon(R.drawable.ic_logo_fg)
                .setContentTitle("Kanairy trade notifications")
                .setContentText(text)
                .setStyle(new Notification.BigTextStyle().bigText(text + ". Native receiver only; does not place trades."))
                .setContentIntent(openApp())
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setShowWhen(false)
                .setCategory(Notification.CATEGORY_SERVICE)
                .setVisibility(Notification.VISIBILITY_PRIVATE)
                .addAction(new Notification.Action.Builder(null, "Stop notifications", stopAction).build());
        if (Build.VERSION.SDK_INT >= 31) builder.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE);
        return builder.build();
    }

    private boolean current(SignedVpsClient.Identity identity) {
        return SignedVpsClient.isCurrent(this, identity) && TradeNotifications.verified(this, identity)
                && TradeNotifications.enabled(this, identity) && TradeNotifications.permitted(this);
    }

    private void updateConnection(SignedVpsClient.Identity identity, String text) {
        // Called only while ACCOUNT_LOCK is held, so a sign-out cannot race publication.
        if (!text.equals(connectionText) && current(identity)) {
            connectionText = text;
            try { getSystemService(NotificationManager.class).notify(CONNECTION_ID, connectionNotification(identity, text)); }
            catch (RuntimeException ignored) { /* Do not let a notification failure terminate scheduled polling. */ }
        }
    }

    private void poll(SignedVpsClient.Identity identity) {
        if (android.os.SystemClock.elapsedRealtime() < retryAfter) return;
        SignedVpsClient.Cancellation request = new SignedVpsClient.Cancellation();
        try {
            final String cursor;
            synchronized (SignedVpsClient.ACCOUNT_LOCK) {
                if (!current(identity)) {
                    if (identity.sameSession(owner)) stopSelf();
                    return;
                }
                cursor = TradeNotifications.state(this).getString("cursor_" + identity.storageKey, "");
                cancellation = request;
            }
            String after = cursor.isEmpty() ? "latest" : cursor;
            SignedVpsClient.Result response = SignedVpsClient.request(identity, "GET", "/api/events?after=" + after, "", request);
            if (response.status != 200) throw new IllegalStateException("event endpoint unavailable");
            synchronized (SignedVpsClient.ACCOUNT_LOCK) {
                // Both account and session are checked AFTER the response and before persistence/notification.
                if (!current(identity)) return;
                SharedPreferences preferences = TradeNotifications.state(this);
                TradeEventBatch batch = TradeEventBatch.parse(response.text, cursor,
                        preferences.getString("seen_" + identity.storageKey, "[]"));
                // Persist BEFORE posting: a crash/restart will not replay alerts already accepted.
                // There is an unavoidable small crash window between this commit and notification delivery.
                boolean persisted = preferences.edit().putString("cursor_" + identity.storageKey, batch.cursor)
                        .putString("seen_" + identity.storageKey, batch.seenJson).commit();
                if (!persisted) throw new IllegalStateException("cursor could not be saved");
                for (JSONObject event : batch.opens) notifyOpen(identity, event);
                backoff = 5000;
                retryAfter = 0;
                updateConnection(identity, "Listening for trade messages from your VPS");
            }
        } catch (Exception ignored) {
            synchronized (SignedVpsClient.ACCOUNT_LOCK) {
                if (current(identity)) {
                    retryAfter = android.os.SystemClock.elapsedRealtime() + backoff;
                    backoff = Math.min(backoff * 2, 300_000);
                    updateConnection(identity, "VPS connection interrupted; retrying automatically");
                }
            }
        } finally {
            if (cancellation == request) cancellation = null;
        }
    }

    private static String shortText(String text, int max) {
        return text.length() <= max ? text : text.substring(0, max);
    }

    private void notifyOpen(SignedVpsClient.Identity identity, JSONObject event) throws Exception {
        String side = event.optString("side", "").toUpperCase(Locale.ROOT);
        if (!"BUY".equals(side) && !"SELL".equals(side)) side = "";
        String text = shortText(event.optString("text", "Trade opened"), 512);
        String details = text;
        if (event.has("lots")) details += "\nLots: " + shortText(event.optString("lots"), 40);
        if (event.has("price")) details += "  Price: " + shortText(event.optString("price"), 40);
        Notification notification = new Notification.Builder(this, TRADE_CHANNEL)
                .setSmallIcon(R.drawable.ic_logo_fg)
                .setContentTitle(side.isEmpty() ? "Trade opened" : side + " trade opened")
                .setContentText(text)
                .setStyle(new Notification.BigTextStyle().bigText(details))
                .setContentIntent(openApp())
                .setAutoCancel(true)
                .setOnlyAlertOnce(true)
                .setCategory(Notification.CATEGORY_EVENT)
                .setVisibility(Notification.VISIBILITY_PRIVATE)
                .setWhen(event.optLong("t", System.currentTimeMillis()))
                .build();
        String tag = "trade:" + identity.storageKey + ":" + SignedVpsClient.sha256(String.valueOf(event.get("id")));
        getSystemService(NotificationManager.class).notify(tag, TRADE_ID, notification);
    }

    @Override public void onDestroy() {
        if (active == this) active = null;
        SignedVpsClient.Cancellation request = cancellation;
        if (request != null) request.cancel();
        if (scheduled != null) scheduled.cancel(true);
        if (worker != null) worker.shutdownNow();
        stopForeground(STOP_FOREGROUND_REMOVE);
        super.onDestroy();
    }

    @Override public IBinder onBind(Intent intent) { return null; }
}
