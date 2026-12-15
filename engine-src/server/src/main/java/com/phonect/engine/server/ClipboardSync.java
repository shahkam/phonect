package com.phonect.engine.server;

import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.ContextWrapper;
import android.os.Build;
import android.os.Handler;
import android.os.HandlerThread;

/**
 * Two-way text clipboard sync, plus the clipboard half of Unicode text
 * input. A dedicated HandlerThread provides the Looper ClipboardManager
 * listeners require in an app_process. The last value we set/received is
 * remembered so a change caused by the host is never echoed straight
 * back (no sync loop).
 *
 * <p>The manager is resolved lazily and independently of {@link #start()}:
 * pasting Unicode text (see InputInjector) must work even when the user
 * turned clipboard <em>sync</em> off. Sync only controls the change
 * listener that publishes phone clipboard changes to the host.</p>
 */
final class ClipboardSync {
    interface Listener {
        void onClipboard(String text);
    }

    private static final int MAX_BYTES = 256 * 1024;
    // Give the clipboard service a beat to publish the new clip before
    // the paste key lands, and the target app a beat to read it before
    // the previous clip is restored. Injection is asynchronous, so
    // restoring immediately could paste the old value instead.
    private static final long PASTE_SETTLE_MS = 40L;
    private static final long PASTE_READ_MS = 140L;

    private final Listener listener;
    private ClipboardManager manager;
    private HandlerThread thread;
    private ClipboardManager.OnPrimaryClipChangedListener changeListener;
    private volatile String lastValue;
    private volatile boolean running;

    ClipboardSync(Listener listener) {
        this.listener = listener;
    }

    synchronized void start() {
        if (running) return;
        try {
            ClipboardManager resolved = ensureManager();
            thread = new HandlerThread("phonect-clipboard");
            thread.start();
            Handler handler = new Handler(thread.getLooper());
            changeListener = new ClipboardManager.OnPrimaryClipChangedListener() {
                @Override public void onPrimaryClipChanged() { publishCurrent(); }
            };
            // ClipboardManager in app_process may bind listener to the
            // calling thread's looper; register on our handler thread.
            handler.post(new Runnable() {
                @Override public void run() {
                    try {
                        resolved.addPrimaryClipChangedListener(changeListener);
                        publishCurrent();
                        ServerLog.log("clipboard sync started");
                    } catch (Throwable error) {
                        ServerLog.log("clipboard sync unavailable: " + ServerLog.describe(error));
                    }
                }
            });
            running = true;
        } catch (Throwable error) {
            ServerLog.log("clipboard sync unavailable: " + ServerLog.describe(error)
                    + " (mirroring continues)");
            stop();
        }
    }

    synchronized void stop() {
        running = false;
        if (manager != null && changeListener != null) {
            try { manager.removePrimaryClipChangedListener(changeListener); }
            catch (Throwable ignored) { }
        }
        changeListener = null;
        if (thread != null) {
            try { thread.quitSafely(); } catch (Throwable ignored) { }
            thread = null;
        }
        // Keep the manager: Unicode paste may still be requested while
        // the session winds down, and re-resolving is cheap anyway.
    }

    void setFromHost(String text) {
        if (text == null) return;
        if (text.getBytes(Protocol.UTF_8).length > MAX_BYTES) {
            ServerLog.log("clipboard from host ignored: exceeds 256 KiB");
            return;
        }
        try {
            ClipboardManager resolved = ensureManager();
            // Suppress the echo before setting: the change listener can
            // fire on another thread as soon as the clip lands.
            lastValue = text;
            resolved.setPrimaryClip(ClipData.newPlainText("Phonect", text));
        } catch (Throwable error) {
            ServerLog.log("setting phone clipboard failed: " + ServerLog.describe(error));
        }
    }

    /**
     * Puts {@code text} on the phone clipboard, runs {@code pasteAction}
     * (the paste key injection), then restores whatever clip was there
     * before. This is how characters with no key mapping (Persian,
     * Arabic, CJK, emoji, ...) get typed: the virtual keyboard map
     * cannot produce them, but every text field accepts a paste.
     *
     * <p>Both the temporary clip and the restored clip are marked as
     * our own last value first, so clipboard sync never echoes either
     * one to the host and clobbers the desktop clipboard.</p>
     *
     * @return true when the clip was set and the paste key was sent
     */
    synchronized boolean pasteText(String text, Runnable pasteAction) {
        if (text == null || text.length() == 0 || pasteAction == null) return false;
        ClipboardManager resolved;
        try {
            resolved = ensureManager();
        } catch (Throwable error) {
            ServerLog.log("unicode paste unavailable: " + ServerLog.describe(error));
            return false;
        }
        ClipData previous = null;
        boolean hadPrevious = false;
        try {
            previous = resolved.getPrimaryClip();
            hadPrevious = previous != null && previous.getItemCount() > 0;
        } catch (Throwable ignored) {
            // Reading can be denied on some builds; paste still works,
            // we just cannot restore what we could not read.
        }
        try {
            lastValue = text;
            resolved.setPrimaryClip(ClipData.newPlainText("Phonect", text));
        } catch (Throwable error) {
            ServerLog.log("unicode paste failed setting clipboard: "
                    + ServerLog.describe(error));
            return false;
        }
        sleepQuietly(PASTE_SETTLE_MS);
        try {
            pasteAction.run();
        } finally {
            sleepQuietly(PASTE_READ_MS);
            restore(resolved, previous, hadPrevious);
        }
        return true;
    }

    private void restore(ClipboardManager resolved, ClipData previous, boolean hadPrevious) {
        try {
            if (hadPrevious) {
                String restored = textOf(previous);
                if (restored != null) lastValue = restored;
                resolved.setPrimaryClip(previous);
            } else if (Build.VERSION.SDK_INT >= 28) {
                lastValue = "";
                resolved.clearPrimaryClip();
            } else {
                lastValue = "";
                resolved.setPrimaryClip(ClipData.newPlainText("Phonect", ""));
            }
        } catch (Throwable ignored) {
            // Best effort: leaving the typed text on the clipboard is
            // a minor wart, never a reason to fail the input.
        }
    }

    private String textOf(ClipData clip) {
        try {
            if (clip == null || clip.getItemCount() == 0) return null;
            CharSequence value = clip.getItemAt(0)
                    .coerceToText(DisplayProbe.systemContext());
            return value == null ? null : value.toString();
        } catch (Throwable ignored) {
            return null;
        }
    }

    private ClipboardManager ensureManager() {
        ClipboardManager existing = manager;
        if (existing != null) return existing;
        Context context = DisplayProbe.systemContext();
        if (context == null) throw new IllegalStateException("system context unavailable");
        Context shellContext = new ContextWrapper(context) {
            @Override public String getPackageName() { return "com.android.shell"; }
            @Override public String getOpPackageName() { return "com.android.shell"; }
        };
        Object service = shellContext.getSystemService(Context.CLIPBOARD_SERVICE);
        if (!(service instanceof ClipboardManager)) {
            throw new IllegalStateException("clipboard service unavailable");
        }
        manager = (ClipboardManager) service;
        return manager;
    }

    private void publishCurrent() {
        if (!running || manager == null) return;
        try {
            ClipData clip = manager.getPrimaryClip();
            if (clip == null || clip.getItemCount() == 0) return;
            CharSequence value = clip.getItemAt(0).coerceToText(DisplayProbe.systemContext());
            if (value == null) return;
            String text = value.toString();
            if (text.equals(lastValue)) return;
            if (text.getBytes(Protocol.UTF_8).length > MAX_BYTES) {
                ServerLog.log("phone clipboard ignored: exceeds 256 KiB");
                return;
            }
            lastValue = text;
            listener.onClipboard(text);
        } catch (Throwable error) {
            ServerLog.log("reading phone clipboard failed: " + ServerLog.describe(error));
        }
    }

    private static void sleepQuietly(long ms) {
        try {
            Thread.sleep(ms);
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
        }
    }
}
