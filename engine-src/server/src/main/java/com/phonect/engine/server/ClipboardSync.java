package com.phonect.engine.server;

import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.ContextWrapper;
import android.os.Handler;
import android.os.HandlerThread;

/**
 * Two-way text clipboard sync. A dedicated HandlerThread provides the
 * Looper ClipboardManager listeners require in an app_process. The
 * last value we set/received is remembered so a change caused by the
 * host is never echoed straight back (no sync loop).
 */
final class ClipboardSync {
    interface Listener {
        void onClipboard(String text);
    }

    private static final int MAX_BYTES = 256 * 1024;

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
                        manager.addPrimaryClipChangedListener(changeListener);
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
        manager = null;
        changeListener = null;
        if (thread != null) {
            try { thread.quitSafely(); } catch (Throwable ignored) { }
            thread = null;
        }
    }

    void setFromHost(String text) {
        if (!running || manager == null || text == null) return;
        if (text.getBytes(Protocol.UTF_8).length > MAX_BYTES) {
            ServerLog.log("clipboard from host ignored: exceeds 256 KiB");
            return;
        }
        lastValue = text;
        try {
            manager.setPrimaryClip(ClipData.newPlainText("Phonect", text));
        } catch (Throwable error) {
            ServerLog.log("setting phone clipboard failed: " + ServerLog.describe(error));
        }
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
}
