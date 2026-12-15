package com.phonect.engine.server;

import android.content.Context;
import android.os.SystemClock;
import android.view.InputDevice;
import android.view.InputEvent;
import android.view.KeyCharacterMap;
import android.view.KeyEvent;
import android.view.MotionEvent;

import java.lang.reflect.Method;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Injects host input into the device through the input manager service.
 *
 * <p>The injection entry point is a hidden platform API, reached by
 * reflection; the shell user is normally permitted to use it. Events are
 * injected asynchronously (mode 0) so a slow target window cannot stall the
 * control thread. Coordinates arrive normalised to 0..1 against the encoded
 * picture and are scaled by the <em>display</em> size, because input is
 * dispatched in display coordinates, not encoder coordinates.</p>
 *
 * <p>Touch state is tracked per pointer so multi-touch gestures produce a
 * single coherent {@link MotionEvent} stream with proper pointer-down/up
 * actions, as the Android input documentation requires; sending each
 * pointer as an independent event breaks gestures in most applications.</p>
 */
final class InputInjector {
    static final int ACTION_DOWN = 0;
    static final int ACTION_UP = 1;
    static final int ACTION_MOVE = 2;
    static final int ACTION_CANCEL = 3;

    private static final int INJECT_MODE_ASYNC = 0;
    private static final int INJECT_MODE_WAIT_FOR_FINISH = 2;
    private static final int VIRTUAL_DEVICE_ID = -1;

    private static final class Pointer {
        float x;
        float y;
        float pressure;
    }

    private final Map<Integer, Pointer> pointers = new LinkedHashMap<Integer, Pointer>();
    private volatile int displayWidth = 1080;
    private volatile int displayHeight = 2400;
    private long touchDownTimeMs;

    private Object inputManager;
    private Method injectMethod;
    private boolean displayIdFailureLogged;
    private ClipboardSync clipboard;
    private final UhidKeyboard uhidKeyboard = new UhidKeyboard();
    private long lastPasteLogMs;
    private long lastSkipLogMs;
    // Paste-fallback coalescing: if UHID is unavailable every paste
    // shows a system toast, so buffered unicode is pasted once per
    // pause/sentence instead of once per keystroke chunk.
    private final StringBuilder pasteBuffer = new StringBuilder();
    private long pasteBufferSinceMs;
    private long pasteBufferLastMs;
    private Thread pasteTimer;
    private static final long PASTE_IDLE_MS = 900L;
    private static final long PASTE_MAX_WAIT_MS = 2500L;

    /** Clipboard used to paste characters with no key mapping. */
    void setClipboard(ClipboardSync clipboard) {
        this.clipboard = clipboard;
    }

    void setDisplaySize(int width, int height) {
        if (width > 0 && height > 0) {
            displayWidth = width;
            displayHeight = height;
        }
    }

    // ------------------------------------------------------------------
    // Touch
    // ------------------------------------------------------------------

    synchronized void touch(int action, int pointerId,
                            float normX, float normY, float pressure) {
        float x = clamp01(normX) * displayWidth;
        float y = clamp01(normY) * displayHeight;
        float safePressure = pressure > 0f ? Math.min(pressure, 1f) : 1f;
        long now = SystemClock.uptimeMillis();

        switch (action) {
            case ACTION_DOWN: {
                boolean first = pointers.isEmpty();
                Pointer pointer = new Pointer();
                pointer.x = x;
                pointer.y = y;
                pointer.pressure = safePressure;
                pointers.put(Integer.valueOf(pointerId), pointer);
                if (first) {
                    touchDownTimeMs = now;
                }
                int index = indexOf(pointerId);
                int eventAction = first
                        ? MotionEvent.ACTION_DOWN
                        : MotionEvent.ACTION_POINTER_DOWN
                                | (index << MotionEvent.ACTION_POINTER_INDEX_SHIFT);
                dispatchMotion(eventAction, now);
                break;
            }
            case ACTION_MOVE: {
                Pointer pointer = pointers.get(Integer.valueOf(pointerId));
                if (pointer == null) {
                    // A move for an unknown pointer (host reconnected
                    // mid-gesture, say): adopt it silently so later moves
                    // and the eventual up stay consistent.
                    pointer = new Pointer();
                    pointers.put(Integer.valueOf(pointerId), pointer);
                    if (pointers.size() == 1) {
                        touchDownTimeMs = now;
                    }
                }
                pointer.x = x;
                pointer.y = y;
                pointer.pressure = safePressure;
                dispatchMotion(MotionEvent.ACTION_MOVE, now);
                break;
            }
            case ACTION_UP: {
                Pointer pointer = pointers.get(Integer.valueOf(pointerId));
                if (pointer == null) {
                    return;
                }
                pointer.x = x;
                pointer.y = y;
                pointer.pressure = safePressure;
                int index = indexOf(pointerId);
                int eventAction = pointers.size() == 1
                        ? MotionEvent.ACTION_UP
                        : MotionEvent.ACTION_POINTER_UP
                                | (index << MotionEvent.ACTION_POINTER_INDEX_SHIFT);
                dispatchMotion(eventAction, now);
                pointers.remove(Integer.valueOf(pointerId));
                break;
            }
            case ACTION_CANCEL:
            default: {
                if (!pointers.isEmpty()) {
                    dispatchMotion(MotionEvent.ACTION_CANCEL, now);
                    pointers.clear();
                }
                break;
            }
        }
    }

    /** Cancels any in-progress gesture (rotation, disconnect, restart). */
    synchronized void cancelTouch() {
        if (!pointers.isEmpty()) {
            dispatchMotion(MotionEvent.ACTION_CANCEL, SystemClock.uptimeMillis());
            pointers.clear();
        }
    }

    private int indexOf(int pointerId) {
        int index = 0;
        for (Integer id : pointers.keySet()) {
            if (id.intValue() == pointerId) {
                return index;
            }
            index++;
        }
        return 0;
    }

    private void dispatchMotion(int action, long eventTimeMs) {
        int count = pointers.size();
        if (count == 0) {
            return;
        }
        MotionEvent.PointerProperties[] properties =
                new MotionEvent.PointerProperties[count];
        MotionEvent.PointerCoords[] coords = new MotionEvent.PointerCoords[count];
        int i = 0;
        for (Map.Entry<Integer, Pointer> entry : pointers.entrySet()) {
            MotionEvent.PointerProperties props = new MotionEvent.PointerProperties();
            props.id = entry.getKey().intValue();
            props.toolType = MotionEvent.TOOL_TYPE_FINGER;
            properties[i] = props;

            MotionEvent.PointerCoords coord = new MotionEvent.PointerCoords();
            coord.x = entry.getValue().x;
            coord.y = entry.getValue().y;
            coord.pressure = entry.getValue().pressure;
            coord.size = 1f;
            coords[i] = coord;
            i++;
        }
        long downTime = touchDownTimeMs > 0 ? touchDownTimeMs : eventTimeMs;
        MotionEvent event = MotionEvent.obtain(downTime, eventTimeMs, action, count,
                properties, coords, 0, 0, 1f, 1f,
                VIRTUAL_DEVICE_ID, 0, InputDevice.SOURCE_TOUCHSCREEN, 0);
        try {
            inject(event);
        } finally {
            event.recycle();
        }
    }

    // ------------------------------------------------------------------
    // Scroll, keys, text
    // ------------------------------------------------------------------

    void scroll(float normX, float normY, float deltaX, float deltaY) {
        flushBufferedPaste();
        long now = SystemClock.uptimeMillis();
        MotionEvent.PointerProperties[] properties = new MotionEvent.PointerProperties[1];
        properties[0] = new MotionEvent.PointerProperties();
        properties[0].id = 0;
        properties[0].toolType = MotionEvent.TOOL_TYPE_MOUSE;

        MotionEvent.PointerCoords[] coords = new MotionEvent.PointerCoords[1];
        coords[0] = new MotionEvent.PointerCoords();
        coords[0].x = clamp01(normX) * displayWidth;
        coords[0].y = clamp01(normY) * displayHeight;
        coords[0].setAxisValue(MotionEvent.AXIS_HSCROLL, deltaX);
        coords[0].setAxisValue(MotionEvent.AXIS_VSCROLL, deltaY);

        MotionEvent event = MotionEvent.obtain(now, now, MotionEvent.ACTION_SCROLL, 1,
                properties, coords, 0, 0, 1f, 1f,
                VIRTUAL_DEVICE_ID, 0, InputDevice.SOURCE_TOUCHSCREEN, 0);
        try {
            inject(event);
        } finally {
            event.recycle();
        }
    }

    void key(int keyCode, boolean down) {
        if (down) flushBufferedPaste();
        long now = SystemClock.uptimeMillis();
        KeyEvent event = new KeyEvent(now, now,
                down ? KeyEvent.ACTION_DOWN : KeyEvent.ACTION_UP,
                keyCode, 0, 0, VIRTUAL_DEVICE_ID, 0, 0,
                InputDevice.SOURCE_KEYBOARD);
        inject(event);
    }

    /**
     * Types text in order. Characters the virtual keyboard map can
     * produce go as real key events; runs it cannot (Persian/Arabic,
     * CJK, emoji, most non-Latin scripts) go as Unicode key events
     * (ACTION_MULTIPLE character string) -- normal typing, no
     * clipboard and no paste toast. Verified clipboard + Ctrl+V is
     * only the last fallback if key-event injection is refused.
     *
     * <p>Segments are flushed in original order, so mixed text like
     * "hello \u0633\u0644\u0627\u0645 123" lands exactly as typed. The host
     * batches keystrokes, so a paste normally carries a whole word or
     * more, not one character at a time.</p>
     */
    void text(String text) {
        if (text == null || text.length() == 0) {
            return;
        }
        KeyCharacterMap map = KeyCharacterMap.load(KeyCharacterMap.VIRTUAL_KEYBOARD);
        List<KeyEvent> pendingKeys = new ArrayList<KeyEvent>();
        StringBuilder pendingPaste = new StringBuilder();
        int skipped = 0;
        int i = 0;
        while (i < text.length()) {
            char c = text.charAt(i);
            int special = specialKeyCode(c);
            if (special != KeyEvent.KEYCODE_UNKNOWN) {
                skipped += flushPaste(pendingKeys, pendingPaste);
                long now = SystemClock.uptimeMillis();
                pendingKeys.add(new KeyEvent(now, now, KeyEvent.ACTION_DOWN, special,
                        0, 0, VIRTUAL_DEVICE_ID, 0, 0, InputDevice.SOURCE_KEYBOARD));
                pendingKeys.add(new KeyEvent(now, now, KeyEvent.ACTION_UP, special,
                        0, 0, VIRTUAL_DEVICE_ID, 0, 0, InputDevice.SOURCE_KEYBOARD));
                i++;
                continue;
            }
            // Consume a run of ordinary characters in one translation;
            // that preserves dead-key composition for Latin scripts.
            int start = i;
            while (i < text.length()
                    && specialKeyCode(text.charAt(i)) == KeyEvent.KEYCODE_UNKNOWN) {
                i++;
            }
            char[] run = text.substring(start, i).toCharArray();
            KeyEvent[] translated = map == null ? null : map.getEvents(run);
            if (translated != null) {
                skipped += flushPaste(pendingKeys, pendingPaste);
                for (KeyEvent event : translated) {
                    pendingKeys.add(event);
                }
                continue;
            }
            // Mixed/unmappable run: split per character, grouping
            // consecutive unmappable ones into a single paste.
            for (char single : run) {
                KeyEvent[] one = map == null ? null : map.getEvents(new char[]{single});
                if (one == null) {
                    pendingPaste.append(single);
                } else {
                    skipped += flushPaste(pendingKeys, pendingPaste);
                    for (KeyEvent event : one) {
                        pendingKeys.add(event);
                    }
                }
            }
        }
        // Order matters: keys queued before a paste must land first.
        flushKeys(pendingKeys);
        skipped += flushPaste(pendingKeys, pendingPaste);
        if (skipped > 0) {
            long now = SystemClock.uptimeMillis();
            if (now - lastSkipLogMs >= 10000L) {
                lastSkipLogMs = now;
                ServerLog.log("text input: " + skipped
                        + " character(s) could not be typed or pasted and were skipped");
            }
        }
    }

    private void flushKeys(List<KeyEvent> events) {
        for (KeyEvent event : events) {
            event.setSource(InputDevice.SOURCE_KEYBOARD);
            inject(event);
        }
        events.clear();
    }

    /**
     * Pastes the buffered unmappable run, if any.
     *
     * @return characters skipped because no clipboard was available
     */
    private int flushPaste(List<KeyEvent> pendingKeys, StringBuilder pendingPaste) {
        if (pendingPaste.length() == 0) {
            return 0;
        }
        flushKeys(pendingKeys);
        final String chunk = pendingPaste.toString();
        pendingPaste.setLength(0);
        int chars = chunk.codePointCount(0, chunk.length());
        // Primary path: UHID virtual keyboard with the Persian layout
        // selected -- real keystrokes, normal typing like English, no
        // clipboard, no paste toast. ACTION_MULTIPLE unicode events
        // are deprecated and refused/dropped on modern Android
        // (Xiaomi Android 15), so they are only a fallback.
        if (uhidKeyboard.type(chunk)) {
            diag("unicode chunk (" + chars + " chars) typed via UHID keyboard");
            return 0;
        }
        // UHID unavailable (reason logged once by UhidKeyboard):
        // coalesce into one paste per pause/sentence so the system
        // "pasted from clipboard" toast does not fire per keystroke.
        synchronized (pasteBuffer) {
            if (pasteBuffer.length() == 0) {
                pasteBufferSinceMs = SystemClock.uptimeMillis();
                diag("UHID unavailable (" + uhidKeyboard.failureReason()
                        + "); batching paste fallback");
            }
            pasteBuffer.append(chunk);
            pasteBufferLastMs = SystemClock.uptimeMillis();
            boolean sentenceEnd = chunk.endsWith(".") || chunk.endsWith("؟")
                    || chunk.endsWith("!") || chunk.endsWith("?") || chunk.endsWith("\n");
            if (sentenceEnd || pasteBuffer.length() >= 64) {
                // fall through to immediate flush below
            } else {
                startPasteTimerLocked();
                return 0;
            }
        }
        flushBufferedPaste();
        return 0;
    }

    private void startPasteTimerLocked() {
        if (pasteTimer != null && pasteTimer.isAlive()) return;
        pasteTimer = new Thread(new Runnable() {
            @Override public void run() {
                while (true) {
                    try {
                        Thread.sleep(150L);
                    } catch (InterruptedException ignored) {
                        return;
                    }
                    synchronized (pasteBuffer) {
                        if (pasteBuffer.length() == 0) return;
                        long now = SystemClock.uptimeMillis();
                        if (now - pasteBufferLastMs >= PASTE_IDLE_MS
                                || now - pasteBufferSinceMs >= PASTE_MAX_WAIT_MS) {
                            break;
                        }
                    }
                }
                flushBufferedPaste();
            }
        }, "phonect-paste-batch");
        pasteTimer.setDaemon(true);
        pasteTimer.start();
    }

    /** Pastes buffered unicode once (ACTION_MULTIPLE, then clipboard). */
    void flushBufferedPaste() {
        final String chunk;
        synchronized (pasteBuffer) {
            if (pasteBuffer.length() == 0) return;
            chunk = pasteBuffer.toString();
            pasteBuffer.setLength(0);
        }
        int chars = chunk.codePointCount(0, chunk.length());
        boolean accepted = injectUnicodeText(chunk);
        diag("unicode chunk (" + chars + " chars) via KeyEvent ACTION_MULTIPLE "
                + (accepted ? "accepted" : "REFUSED"));
        if (accepted) return;
        ClipboardSync clip = clipboard;
        int result = clip == null ? ClipboardSync.PASTE_UNAVAILABLE
                : clip.pasteText(chunk, new ClipboardSync.PasteAction() {
                    @Override public boolean paste() {
                        return injectCtrlV();
                    }
                });
        diag("unicode chunk (" + chars + " chars) clipboard fallback result=" + result);
    }

    /**
     * Ctrl+V as a real chord (Ctrl down, V with ctrl meta, Ctrl up),
     * wait-for-finish so the target has read the clip before the
     * caller restores it. KEYCODE_PASTE alone is ignored by some
     * MIUI/HyperOS builds/apps, which is why it is only the fallback
     * when the chord injection itself is refused.
     */
    private boolean injectCtrlV() {
        long now = SystemClock.uptimeMillis();
        int meta = KeyEvent.META_CTRL_ON | KeyEvent.META_CTRL_LEFT_ON;
        boolean ok = inject(new KeyEvent(now, now, KeyEvent.ACTION_DOWN,
                KeyEvent.KEYCODE_CTRL_LEFT, 0, meta, VIRTUAL_DEVICE_ID, 0, 0,
                InputDevice.SOURCE_KEYBOARD), INJECT_MODE_WAIT_FOR_FINISH);
        ok = inject(new KeyEvent(now, now, KeyEvent.ACTION_DOWN,
                KeyEvent.KEYCODE_V, 0, meta, VIRTUAL_DEVICE_ID, 0, 0,
                InputDevice.SOURCE_KEYBOARD), INJECT_MODE_WAIT_FOR_FINISH) && ok;
        ok = inject(new KeyEvent(now, now, KeyEvent.ACTION_UP,
                KeyEvent.KEYCODE_V, 0, meta, VIRTUAL_DEVICE_ID, 0, 0,
                InputDevice.SOURCE_KEYBOARD), INJECT_MODE_WAIT_FOR_FINISH) && ok;
        ok = inject(new KeyEvent(now, now, KeyEvent.ACTION_UP,
                KeyEvent.KEYCODE_CTRL_LEFT, 0, 0, VIRTUAL_DEVICE_ID, 0, 0,
                InputDevice.SOURCE_KEYBOARD), INJECT_MODE_WAIT_FOR_FINISH) && ok;
        if (!ok) {
            diag("Ctrl+V injection refused; trying KEYCODE_PASTE");
            long t = SystemClock.uptimeMillis();
            ok = inject(new KeyEvent(t, t, KeyEvent.ACTION_DOWN,
                    KeyEvent.KEYCODE_PASTE, 0, 0, VIRTUAL_DEVICE_ID, 0, 0,
                    InputDevice.SOURCE_KEYBOARD), INJECT_MODE_WAIT_FOR_FINISH);
            ok = inject(new KeyEvent(t, t, KeyEvent.ACTION_UP,
                    KeyEvent.KEYCODE_PASTE, 0, 0, VIRTUAL_DEVICE_ID, 0, 0,
                    InputDevice.SOURCE_KEYBOARD), INJECT_MODE_WAIT_FOR_FINISH) && ok;
        }
        return ok;
    }

    /** Releases the UHID keyboard device (session teardown). */
    void close() {
        flushBufferedPaste();
        uhidKeyboard.close();
    }

    /** Unicode string as one ACTION_MULTIPLE / KEYCODE_UNKNOWN event. */
    private boolean injectUnicodeText(String chunk) {
        long now = SystemClock.uptimeMillis();
        KeyEvent event = new KeyEvent(now, chunk,
                KeyCharacterMap.VIRTUAL_KEYBOARD, 0);
        event.setSource(InputDevice.SOURCE_KEYBOARD);
        return inject(event, INJECT_MODE_WAIT_FOR_FINISH);
    }

    private void diag(String message) {
        long now = SystemClock.uptimeMillis();
        if (now - lastPasteLogMs >= 2000L) {
            lastPasteLogMs = now;
            ServerLog.log("[text-diag] " + message);
        }
    }

    private static int specialKeyCode(char c) {
        switch (c) {
            case '\n':
            case '\r':
                return KeyEvent.KEYCODE_ENTER;
            case '\t':
                return KeyEvent.KEYCODE_TAB;
            case '\b':
                return KeyEvent.KEYCODE_DEL;
            default:
                return KeyEvent.KEYCODE_UNKNOWN;
        }
    }

    // ------------------------------------------------------------------
    // Injection plumbing
    // ------------------------------------------------------------------

    private boolean inject(InputEvent event) {
        return inject(event, INJECT_MODE_ASYNC);
    }

    private boolean inject(InputEvent event, int mode) {
        setDisplayId(event);
        try {
            Method method = injectMethod();
            Object result = method.invoke(inputManager, event,
                    Integer.valueOf(mode));
            if (result instanceof Boolean && !((Boolean) result).booleanValue()) {
                ServerLog.log("input injection refused for " + event.getClass().getSimpleName());
                return false;
            }
            return true;
        } catch (Throwable error) {
            // Drop the cached service handle; the next event re-resolves it,
            // which recovers from the input service restarting underneath us.
            inputManager = null;
            injectMethod = null;
            ServerLog.log("input injection failed: " + ServerLog.describe(error));
            return false;
        }
    }

    private Method injectMethod() throws Exception {
        if (injectMethod != null && inputManager != null) {
            return injectMethod;
        }
        Object manager = resolveInputManager();
        if (manager == null) {
            throw new IllegalStateException("input manager service unavailable");
        }
        Method method = findInjectMethod(manager.getClass());
        if (method == null) {
            throw new NoSuchMethodException(
                    "injectInputEvent not found on " + manager.getClass().getName());
        }
        inputManager = manager;
        injectMethod = method;
        return method;
    }

    private Object resolveInputManager() {
        Context context = DisplayProbe.systemContext();
        if (context != null) {
            try {
                Object service = context.getSystemService(Context.INPUT_SERVICE);
                if (service != null) {
                    return service;
                }
            } catch (Throwable ignored) {
                // Try the reflective singletons below.
            }
        }
        String[] classNames = new String[]{
                "android.hardware.input.InputManager",
                "android.hardware.input.InputManagerGlobal",
        };
        for (String className : classNames) {
            try {
                Class<?> clazz = Class.forName(className);
                Method getInstance = clazz.getDeclaredMethod("getInstance");
                getInstance.setAccessible(true);
                Object instance = getInstance.invoke(null);
                if (instance != null) {
                    return instance;
                }
            } catch (Throwable ignored) {
                // Next candidate.
            }
        }
        return null;
    }

    private static Method findInjectMethod(Class<?> owner) {
        Class<?> current = owner;
        while (current != null) {
            try {
                Method method = current.getDeclaredMethod(
                        "injectInputEvent", InputEvent.class, int.class);
                method.setAccessible(true);
                return method;
            } catch (Throwable ignored) {
                current = current.getSuperclass();
            }
        }
        return null;
    }

    /** Targets the main display where the platform exposes that knob. */
    private void setDisplayId(InputEvent event) {
        try {
            Method method = event.getClass().getMethod("setDisplayId", int.class);
            method.invoke(event, Integer.valueOf(0));
        } catch (Throwable error) {
            if (!displayIdFailureLogged) {
                displayIdFailureLogged = true;
                ServerLog.log("setDisplayId unavailable ("
                        + ServerLog.describe(error) + "); relying on defaults");
            }
        }
    }

    private static float clamp01(float value) {
        if (Float.isNaN(value)) {
            return 0f;
        }
        return Math.max(0f, Math.min(1f, value));
    }
}
