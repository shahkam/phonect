package com.phonect.engine.server;

import android.content.ClipData;
import android.content.Context;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.IBinder;
import android.os.Process;

import java.lang.reflect.Method;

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
    private static final long PASTE_SETTLE_MS = 80L;
    // MIUI/HyperOS dispatch of an injected paste can lag well past the
    // old 140 ms; restoring before the target reads the clip pastes the
    // previous value (or nothing). The paste keys themselves are now
    // injected wait-for-finish, and this is the extra margin.
    private static final long PASTE_READ_MS = 350L;

    /** pasteText outcomes, so the caller can pick a fallback strategy. */
    static final int PASTE_OK = 0;           // clip verified, paste sent
    static final int PASTE_CLIP_BLOCKED = 1; // set threw / read-back mismatch
    static final int PASTE_UNAVAILABLE = 2;  // no clipboard manager

    interface PasteAction {
        /** @return true when the paste key injection was accepted */
        boolean paste();
    }

    private final Listener listener;
    private Object clipboardService; // android.content.IClipboard (hidden)
    private static final String SHELL_PACKAGE = "com.android.shell";
    private HandlerThread thread;
    private volatile String lastValue;
    private volatile boolean running;

    ClipboardSync(Listener listener) {
        this.listener = listener;
    }

    synchronized void start() {
        if (running) return;
        try {
            ensureService();
            thread = new HandlerThread("phonect-clipboard");
            thread.start();
            final Handler handler = new Handler(thread.getLooper());
            running = true;
            // Poll instead of OnPrimaryClipChangedListener: registering a
            // listener through ClipboardManager validates the context
            // package ("android") against shell uid 2000 and throws
            // SecurityException on Android 15/MIUI. Polling the service
            // directly as com.android.shell avoids that entirely.
            handler.post(new Runnable() {
                @Override public void run() {
                    if (!running) return;
                    publishCurrent();
                    handler.postDelayed(this, 1000L);
                }
            });
            ServerLog.log("clipboard sync started (IClipboard as " + SHELL_PACKAGE + ")");
        } catch (Throwable error) {
            ServerLog.log("clipboard sync unavailable: " + ServerLog.describe(error)
                    + " (mirroring continues)");
            stop();
        }
    }

    synchronized void stop() {
        running = false;
        if (thread != null) {
            try { thread.quitSafely(); } catch (Throwable ignored) { }
            thread = null;
        }
    }

    void setFromHost(String text) {
        if (text == null) return;
        if (text.getBytes(Protocol.UTF_8).length > MAX_BYTES) {
            ServerLog.log("clipboard from host ignored: exceeds 256 KiB");
            return;
        }
        try {
            ensureService();
            lastValue = text;
            setClip(ClipData.newPlainText("Phonect", text));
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
    synchronized int pasteText(String text, PasteAction pasteAction) {
        if (text == null || text.length() == 0 || pasteAction == null) return PASTE_UNAVAILABLE;
        try {
            ensureService();
        } catch (Throwable error) {
            ServerLog.log("[text-diag] clipboard service unavailable: "
                    + ServerLog.describe(error));
            return PASTE_UNAVAILABLE;
        }
        ClipData previous = null;
        boolean hadPrevious = false;
        try {
            previous = getClip();
            hadPrevious = previous != null && previous.getItemCount() > 0;
        } catch (Throwable error) {
            ServerLog.log("[text-diag] reading previous clip failed: "
                    + ServerLog.describe(error));
        }
        // Set, then read back and verify. MIUI/HyperOS can silently
        // no-op a background/shell clipboard write; without read-back
        // the paste key then pastes the old clip or nothing and the
        // failure is invisible. One retry covers a slow service.
        boolean verified = false;
        for (int attempt = 1; attempt <= 2 && !verified; attempt++) {
            try {
                lastValue = text;
                setClip(ClipData.newPlainText("Phonect", text));
            } catch (Throwable error) {
                ServerLog.log("[text-diag] setPrimaryClip threw (attempt " + attempt
                        + "): " + ServerLog.describe(error));
                return PASTE_CLIP_BLOCKED;
            }
            sleepQuietly(PASTE_SETTLE_MS);
            String readBack = null;
            try {
                readBack = textOf(getClip());
            } catch (Throwable error) {
                ServerLog.log("[text-diag] clip read-back threw: "
                        + ServerLog.describe(error));
            }
            verified = text.equals(readBack);
            ServerLog.log("[text-diag] clip set attempt " + attempt + ": read-back "
                    + (verified ? "matches (" + text.length() + " chars)"
                            : readBack == null ? "null (write blocked or read denied)"
                            : "MISMATCH, clip holds " + readBack.length() + " chars"));
        }
        if (!verified) {
            // Do not send a paste key: it would paste whatever the clip
            // actually holds. Caller falls back to unicode key events.
            restore(previous, hadPrevious);
            return PASTE_CLIP_BLOCKED;
        }
        boolean accepted = false;
        try {
            accepted = pasteAction.paste();
        } finally {
            sleepQuietly(PASTE_READ_MS);
            // Restore only if the clip is still ours; if the user/app
            // changed it meanwhile, leave theirs alone.
            String current = null;
            try { current = textOf(getClip()); }
            catch (Throwable ignored) { }
            if (current == null || text.equals(current)) {
                restore(previous, hadPrevious);
            } else {
                ServerLog.log("[text-diag] clip changed during paste; not restoring");
            }
        }
        ServerLog.log("[text-diag] paste key injection "
                + (accepted ? "accepted" : "REFUSED"));
        return PASTE_OK;
    }

    private void restore(ClipData previous, boolean hadPrevious) {
        try {
            if (hadPrevious) {
                String restored = textOf(previous);
                if (restored != null) lastValue = restored;
                setClip(previous);
            } else {
                lastValue = "";
                clearClip();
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

    /**
     * Direct IClipboard access as com.android.shell.
     *
     * <p>Root cause of "Package android does not belong to 2000":
     * ContextWrapper.getSystemService() delegates to the base system
     * context, so ClipboardManager is built with package "android"
     * while we run as shell uid 2000, and ClipboardService validates
     * package-vs-uid. MirrorDisplay avoids this by constructing
     * DisplayManager reflectively with the shell context; here we go
     * one level lower and call IClipboard with the shell package
     * explicitly, which is what the service validates.</p>
     */
    private Object ensureService() throws Exception {
        Object existing = clipboardService;
        if (existing != null) return existing;
        Class<?> serviceManager = Class.forName("android.os.ServiceManager");
        Method getService = serviceManager.getDeclaredMethod("getService", String.class);
        getService.setAccessible(true);
        IBinder binder = (IBinder) getService.invoke(null, Context.CLIPBOARD_SERVICE);
        if (binder == null) throw new IllegalStateException("clipboard binder unavailable");
        Class<?> stub = Class.forName("android.content.IClipboard$Stub");
        Method asInterface = stub.getDeclaredMethod("asInterface", IBinder.class);
        asInterface.setAccessible(true);
        Object service = asInterface.invoke(null, binder);
        if (service == null) throw new IllegalStateException("IClipboard unavailable");
        clipboardService = service;
        ServerLog.log("[text-diag] IClipboard resolved, calling as " + SHELL_PACKAGE
                + " uid=" + Process.myUid());
        return service;
    }

    private int userId() {
        // Shell runs as user 0 on the primary user; derive from uid.
        return Process.myUid() / 100000;
    }

    /** Invoke an IClipboard method, tolerating signature drift. */
    private Object callService(String name, Object... leading) throws Exception {
        Object service = ensureService();
        for (Method method : service.getClass().getMethods()) {
            if (!method.getName().equals(name)) continue;
            Class<?>[] types = method.getParameterTypes();
            // Fill (leading..., callingPackage, [attributionTag], userId)
            Object[] args = new Object[types.length];
            int i = 0;
            for (Object arg : leading) {
                if (i < types.length) args[i++] = arg;
            }
            boolean ok = true;
            for (; i < types.length; i++) {
                if (types[i] == String.class) {
                    // First string after leading args is callingPackage;
                    // any later string is attributionTag (null is fine).
                    args[i] = i == leading.length ? SHELL_PACKAGE : null;
                } else if (types[i] == int.class) {
                    args[i] = Integer.valueOf(userId());
                } else {
                    ok = false; break;
                }
            }
            if (!ok) continue;
            method.setAccessible(true);
            return method.invoke(service, args);
        }
        throw new NoSuchMethodException(name + " on IClipboard");
    }

    private void setClip(ClipData clip) throws Exception {
        callService("setPrimaryClip", clip);
    }

    private ClipData getClip() throws Exception {
        Object clip = callService("getPrimaryClip");
        return clip instanceof ClipData ? (ClipData) clip : null;
    }

    private void clearClip() {
        try {
            callService("clearPrimaryClip");
        } catch (Throwable error) {
            try { setClip(ClipData.newPlainText("Phonect", "")); }
            catch (Throwable ignored) { }
        }
    }

    private void publishCurrent() {
        if (!running) return;
        try {
            ClipData clip = getClip();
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
