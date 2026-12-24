package org.logbook.solo;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import android.text.format.DateUtils;
import org.json.JSONException;
import org.json.JSONObject;
import java.util.UUID;

/**
 * Android draws the chronometer. The receiver can bank a split or finish a
 * session even when the Activity and its IndexedDB connection are gone.
 * Keep the latest split until the page acknowledges its exact revision.
 */
public final class TimerNotification extends BroadcastReceiver {
    private static final String CHANNEL = "sessions";
    private static final int ID = 1;
    static final String OPEN = "org.logbook.solo.OPEN_SESSION";

    private static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences("session-notification", Context.MODE_PRIVATE);
    }

    private static NotificationManager manager(Context context) {
        return context.getSystemService(NotificationManager.class);
    }

    static boolean pending(Context context) {
        return prefs(context).getBoolean("pending", false);
    }

    // Called on the WebView bridge thread. Serialise with taps on the main thread.
    static synchronized String sync(Context context, String snapshot, String ack) {
        SharedPreferences prefs = prefs(context);
        try {
            if (snapshot == null) {
                if (prefs.contains("clock")) {
                    prefs.edit().clear().apply();
                    manager(context).cancel(ID);
                }
                return null;
            }
            JSONObject next = new JSONObject(snapshot);
            String current = prefs.getString("clock", null);
            if (current != null) {
                JSONObject old = new JSONObject(current);
                if (old.has("revision") && !old.getString("revision").equals(ack)
                        && old.getString("session").equals(next.getString("session"))) {
                    return current;
                }
                if (snapshot.equals(current)) return null;
            }
            prefs.edit().putString("clock", snapshot).remove("pending").apply();
            show(context, next);
        } catch (JSONException | SecurityException ignored) {
            // An unavailable notification must never block the in-app timer.
        }
        return null;
    }

    static synchronized void refresh(Context context) {
        String current = prefs(context).getString("clock", null);
        if (current == null) return;
        try { show(context, new JSONObject(current)); }
        catch (JSONException | SecurityException ignored) {}
    }

    @Override public void onReceive(Context context, Intent intent) {
        synchronized (TimerNotification.class) {
            SharedPreferences prefs = prefs(context);
            String current = prefs.getString("clock", null);
            if (current == null) return;
            try {
                JSONObject clock = new JSONObject(current);
                if (!identity(clock).equals(intent.getData()) || clock.has("ended")) return;
                String action = intent.getAction();
                long now = System.currentTimeMillis();
                boolean paused = clock.getBoolean("paused");
                if ("resume".equals(action) && paused) {
                    clock.put("paused", false).put("since", now).put("review", false);
                } else if ("end".equals(action) || ("pause".equals(action) && !paused)) {
                    if (!paused) {
                        long since = clock.getLong("since");
                        if (since > now) clock.put("skew", true);
                        clock.put("ms", clock.getLong("ms") + Math.max(0, now - since));
                        clock.put("paused", true);
                    }
                    if ("end".equals(action)) {
                        clock.put("ended", now);
                        clock.put("review", clock.getBoolean("skew") ||
                                clock.getLong("ms") >= clock.getLong("limit"));
                    }
                } else return;
                clock.put("revision", UUID.randomUUID().toString());
                prefs.edit().putString("clock", clock.toString()).putBoolean("pending", true).apply();
                show(context, clock);
            } catch (JSONException | SecurityException ignored) {}
        }
        MainActivity.timerChanged();
    }

    // PendingIntent identity ignores extras. A delayed tap must never operate
    // on a different session, even a later session on the same painting.
    private static Uri identity(JSONObject clock) throws JSONException {
        return new Uri.Builder().scheme("session").authority("timer")
                .appendPath(clock.getString("session"))
                .appendPath(clock.getBoolean("paused") ? "paused" : "running")
                .appendPath(String.valueOf(clock.getLong("ms"))).build();
    }

    private static Notification.Action action(Context context, JSONObject clock,
                                               String command, String label) throws JSONException {
        Intent intent = new Intent(context, TimerNotification.class)
                .setAction(command).setData(identity(clock));
        return new Notification.Action.Builder(null, label,
                PendingIntent.getBroadcast(context, 0, intent, PendingIntent.FLAG_IMMUTABLE)).build();
    }

    private static void show(Context context, JSONObject clock) throws JSONException {
        NotificationManager manager = manager(context);
        boolean review = clock.getBoolean("review");
        if (clock.has("ended") && !review) {
            manager.cancel(ID);
            return;
        }
        if (!manager.areNotificationsEnabled()) return;
        if (Build.VERSION.SDK_INT >= 26 && manager.getNotificationChannel(CHANNEL) == null) {
            NotificationChannel channel = new NotificationChannel(CHANNEL, "Timed sessions",
                    NotificationManager.IMPORTANCE_LOW);
            channel.setShowBadge(false);
            manager.createNotificationChannel(channel);
        }
        Notification.Builder note = Build.VERSION.SDK_INT >= 26
                ? new Notification.Builder(context, CHANNEL) : new Notification.Builder(context);
        Intent open = new Intent(context, MainActivity.class).setAction(OPEN)
                .putExtra("project", clock.getLong("project"));
        PendingIntent project = PendingIntent.getActivity(context, 0, open,
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        note.setSmallIcon(R.drawable.ic_timer).setOngoing(true).setOnlyAlertOnce(true)
            .setVisibility(Notification.VISIBILITY_PRIVATE).setCategory(Notification.CATEGORY_STOPWATCH)
            .setContentTitle(clock.getString("title")).setContentIntent(project);
        long ms = clock.getLong("ms");
        if (clock.getBoolean("paused")) {
            note.setShowWhen(false).setContentText((review ? "Tap to review time · " : "Paused · ")
                    + DateUtils.formatElapsedTime(ms / 1000));
        } else {
            note.setContentText("Timing session").setUsesChronometer(true)
                .setShowWhen(true).setWhen(clock.getLong("since") - ms);
        }
        if (!review) {
            note.addAction(clock.getBoolean("paused") ? action(context, clock, "resume", "Resume")
                    : action(context, clock, "pause", "Pause"));
            note.addAction(action(context, clock, "end", "End"));
        }
        manager.notify(ID, note.build());
    }
}
