package com.kanairy.trader;

import android.content.Context;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

/** Shared wire protocol for the WebView bridge and the read-only notification receiver. */
final class SignedVpsClient {
    /** Credential changes, response acceptance and notification publication use the same lock. */
    static final Object ACCOUNT_LOCK = new Object();
    private static final int MAX_RESPONSE_BYTES = 2_000_000;
    private static final SecureRandom RANDOM = new SecureRandom();

    private SignedVpsClient() { }

    static final class Identity {
        final String base, user, key, session, storageKey;

        Identity(String base, String user, String key, String session) throws Exception {
            this.base = base;
            this.user = user;
            this.key = key;
            this.session = session;
            // Never put the access code or signing key in preference names or notification tags.
            storageKey = sha256(base + "\n" + user + "\n" + key);
        }

        boolean sameSession(Identity other) {
            return other != null && storageKey.equals(other.storageKey) && session.equals(other.session);
        }
    }

    static Identity snapshot(Context context) {
        synchronized (ACCOUNT_LOCK) {
            String base = Cfg.s(context, "vps_url", "");
            String user = Cfg.s(context, "vps_user", "");
            String key = savedKey(context);
            if (base.isEmpty() || user.isEmpty() || key.isEmpty()) return null;
            try { return new Identity(base, user, key, Cfg.s(context, "trade_session", "")); }
            catch (Exception ignored) { return null; }
        }
    }

    /** The display code is already durably saved; use it to recover after Android Keystore restore/reset. */
    static String savedKey(Context context) {
        // The saved code is the single source of truth. The encrypted copy can go stale when the Android
        // Keystore refuses a write, which signed requests with an old key and made a correct code look wrong.
        String code = Cfg.s(context, "vps_code", "").toUpperCase(java.util.Locale.ROOT)
                .replaceAll("[^A-Z0-9]", "").replace('O', '0').replace('I', '1');
        if (code.matches("[A-HJ-NP-Z0-9]{9}")) {
            try { return sha256("kanairy-key:" + code); }
            catch (Exception ignored) { /* fall back to the encrypted copy */ }
        }
        return Vault.get(context, "userkey");
    }

    static boolean isCurrent(Context context, Identity identity) {
        return identity != null && identity.sameSession(snapshot(context));
    }

    static String sha256(String text) throws Exception {
        return hex(MessageDigest.getInstance("SHA-256").digest(text.getBytes(StandardCharsets.UTF_8)));
    }

    private static String hex(byte[] bytes) {
        char[] digits = "0123456789abcdef".toCharArray();
        char[] out = new char[bytes.length * 2];
        for (int i = 0; i < bytes.length; i++) {
            out[i * 2] = digits[(bytes[i] & 255) >>> 4];
            out[i * 2 + 1] = digits[bytes[i] & 15];
        }
        return new String(out);
    }

    static final class Result {
        final int status;
        final String text;
        Result(int status, String text) { this.status = status; this.text = text; }
    }

    /** Lets sign-out/destruction interrupt a blocked poll rather than waiting for its timeout. */
    static final class Cancellation {
        private boolean cancelled;
        private HttpURLConnection connection;

        synchronized void attach(HttpURLConnection value) throws IOException {
            if (cancelled) throw new IOException("cancelled");
            connection = value;
        }

        synchronized void detach() { connection = null; }

        synchronized void cancel() {
            cancelled = true;
            if (connection != null) connection.disconnect();
        }

        synchronized void check() throws IOException {
            if (cancelled || Thread.currentThread().isInterrupted()) throw new IOException("cancelled");
        }
    }

    static Result request(Identity identity, String method, String path, String body,
                          Cancellation cancellation) throws Exception {
        if (identity == null) throw new IOException("not configured");
        if (path == null || !path.startsWith("/") || path.startsWith("//")
                || path.contains("#") || path.contains("\r") || path.contains("\n")) {
            throw new IOException("invalid API path");
        }
        if (cancellation != null) cancellation.check();
        String content = body == null ? "" : body;
        byte[] bytes = content.getBytes(StandardCharsets.UTF_8);
        String timestamp = String.valueOf(System.currentTimeMillis());
        byte[] nonceBytes = new byte[6];
        RANDOM.nextBytes(nonceBytes);
        String nonce = hex(nonceBytes);
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(identity.key.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
        String signature = hex(mac.doFinal((timestamp + "\n" + nonce + "\n" + method + "\n"
                + path + "\n" + content).getBytes(StandardCharsets.UTF_8)));
        URL url = new URL(identity.base + path);
        if (!"https".equals(url.getProtocol()) && !"http".equals(url.getProtocol())) {
            throw new IOException("http(s) only");
        }
        HttpURLConnection connection = (HttpURLConnection) url.openConnection();
        try {
            if (cancellation != null) cancellation.attach(connection);
            connection.setConnectTimeout(8000);
            connection.setReadTimeout(10000);
            // A redirect must not forward signed identity headers to another server.
            connection.setInstanceFollowRedirects(false);
            connection.setUseCaches(false);
            connection.setRequestMethod(method);
            connection.setRequestProperty("X-Ts", timestamp);
            connection.setRequestProperty("X-Nonce", nonce);
            connection.setRequestProperty("X-Sig", signature);
            connection.setRequestProperty("X-Id", identity.user);
            connection.setRequestProperty("Content-Type", "application/json");
            connection.setRequestProperty("Accept", "application/json");
            if (bytes.length != 0) {
                connection.setDoOutput(true);
                connection.setFixedLengthStreamingMode(bytes.length);
                try (OutputStream output = connection.getOutputStream()) { output.write(bytes); }
            }
            int status = connection.getResponseCode();
            InputStream stream = status < 400 ? connection.getInputStream() : connection.getErrorStream();
            String text = "";
            if (stream != null) {
                try (InputStream input = stream; ByteArrayOutputStream output = new ByteArrayOutputStream()) {
                    byte[] buffer = new byte[8192];
                    int count;
                    while ((count = input.read(buffer)) != -1) {
                        if (cancellation != null) cancellation.check();
                        if (count > MAX_RESPONSE_BYTES - output.size()) throw new IOException("response too large");
                        output.write(buffer, 0, count);
                    }
                    text = new String(output.toByteArray(), StandardCharsets.UTF_8);
                }
            }
            return new Result(status, text);
        } finally {
            if (cancellation != null) cancellation.detach();
            connection.disconnect();
        }
    }
}
