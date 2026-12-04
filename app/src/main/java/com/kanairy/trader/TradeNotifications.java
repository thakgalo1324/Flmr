package com.kanairy.trader;

import android.Manifest;
import android.app.NotificationManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;
import java.util.UUID;

/** Account-scoped native notification state; credentials remain in Vault. */
final class TradeNotifications {
    private TradeNotifications() { }

    static SharedPreferences state(Context context) {
        return context.getApplicationContext().getSharedPreferences("trade_notifications", Context.MODE_PRIVATE);
    }

    static boolean enabled(Context context, SignedVpsClient.Identity identity) {
        return identity != null && state(context).getBoolean("enabled_" + identity.storageKey, true);
    }

    static void setEnabled(Context context, SignedVpsClient.Identity identity, boolean enabled) {
        if (identity != null) state(context).edit().putBoolean("enabled_" + identity.storageKey, enabled).apply();
    }

    static boolean verified(Context context, SignedVpsClient.Identity identity) {
        return identity != null && (identity.storageKey + ":" + identity.session)
                .equals(state(context).getString("verified", ""));
    }

    /** Only call after an authenticated GET /api/me returned HTTP 200 and {ok:true}. */
    static boolean acceptValidation(Context context, SignedVpsClient.Identity identity) {
        synchronized (SignedVpsClient.ACCOUNT_LOCK) {
            if (!SignedVpsClient.isCurrent(context, identity)) return false;
            return state(context).edit().putString("verified", identity.storageKey + ":" + identity.session).commit();
        }
    }

    /** Call under ACCOUNT_LOCK before changing credentials, even when reusing the same code. */
    static void accountChanging(Context context) {
        Cfg.putDurable(context, "trade_session", UUID.randomUUID().toString());
        state(context).edit().remove("verified").commit();
        stopAndClear(context);
        // Keep each account's cursor: signing back in must not replay its old events.
    }

    static boolean permitted(Context context) {
        if (Build.VERSION.SDK_INT >= 33 && context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED) return false;
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        return manager != null && manager.areNotificationsEnabled();
    }

    static void stopAndClear(Context context) {
        TradeNotificationService.cancelActiveRequest();
        context.stopService(new Intent(context, TradeNotificationService.class));
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager != null) manager.cancelAll();
    }
}
