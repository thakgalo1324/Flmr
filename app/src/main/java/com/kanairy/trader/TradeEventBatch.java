package com.kanairy.trader;

import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONObject;

/** Pure event protocol logic; no Android lifecycle or trade execution dependencies. */
final class TradeEventBatch {
    private static final int MAX_SEEN = 512;
    final String cursor;
    final String seenJson;
    final ArrayList<JSONObject> opens;

    private TradeEventBatch(String cursor, String seenJson, ArrayList<JSONObject> opens) {
        this.cursor = cursor;
        this.seenJson = seenJson;
        this.opens = opens;
    }

    static TradeEventBatch parse(String response, String previousCursor, String previousSeen) throws Exception {
        JSONObject body = new JSONObject(response);
        if (!body.optBoolean("ok", false)) throw new IllegalStateException("events not ready");
        JSONArray events = body.getJSONArray("events");
        String next = String.valueOf(body.get("cursor"));
        if (!next.matches("[0-9]{1,30}") || events.length() > 1000) {
            throw new IllegalStateException("invalid event response");
        }
        Set<String> seen = new LinkedHashSet<>();
        JSONArray previous = new JSONArray(previousSeen);
        for (int i = 0; i < previous.length(); i++) seen.add(previous.getString(i));
        ArrayList<JSONObject> opens = new ArrayList<>();
        // after=latest initializes a baseline; never replay history on first connection.
        if (!previousCursor.isEmpty()) {
            for (int i = 0; i < events.length(); i++) {
                JSONObject event = events.getJSONObject(i);
                String id = String.valueOf(event.get("id"));
                if (id.isEmpty() || id.length() > 128 || "null".equals(id)) {
                    throw new IllegalStateException("invalid event id");
                }
                if (seen.add(id) && "open".equals(event.optString("k"))) opens.add(event);
            }
        }
        while (seen.size() > MAX_SEEN) seen.remove(seen.iterator().next());
        return new TradeEventBatch(next, new JSONArray(seen).toString(), opens);
    }
}
