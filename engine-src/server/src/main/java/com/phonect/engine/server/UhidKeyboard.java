package com.phonect.engine.server;

import java.io.File;
import java.io.RandomAccessFile;
import java.lang.reflect.Method;
import java.util.HashMap;
import java.util.Map;

/**
 * Virtual HID keyboard through the kernel UHID interface (/dev/uhid),
 * used to type Persian/Arabic text as real keystrokes.
 *
 * <p>Why: ACTION_MULTIPLE unicode KeyEvents are deprecated and refused
 * or dropped by the input dispatcher / IME on modern Android (seen on
 * Xiaomi Android 15), and clipboard paste shows a "pasted from
 * clipboard" toast. A UHID device is a genuine physical keyboard to
 * Android, so keystrokes type normally like English.</p>
 *
 * <p>HID usages are positional, so the device must use a Persian
 * keyboard layout: after creation we enumerate the layouts Android
 * offers for this device (InputManager reflection) and select the
 * Persian/Farsi one (AOSP ships keyboard_layout_persian). Characters
 * are then mapped to the key positions of the standard Persian
 * (ISIRI 9147) layout. If no Persian layout exists on the device we
 * refuse to type rather than emit wrong letters; the caller falls
 * back to unicode KeyEvent, then clipboard.</p>
 *
 * <p>Wire format is the public kernel UHID ABI (linux/uhid.h):
 * packed little-endian uhid_event, UHID_CREATE2=11, UHID_INPUT2=12,
 * UHID_DESTROY=1. The report descriptor is the standard HID boot
 * keyboard descriptor (8-byte input reports).</p>
 */
final class UhidKeyboard {
    private static final String DEVICE_NAME = "Phonect Keyboard";
    private static final int UHID_DESTROY = 1;
    private static final int UHID_CREATE2 = 11;
    private static final int UHID_INPUT2 = 12;
    private static final int BUS_VIRTUAL = 0x06;
    private static final int MOD_LEFT_SHIFT = 0x02;

    // Standard HID boot-protocol keyboard report descriptor.
    private static final byte[] REPORT_DESCRIPTOR = new byte[]{
            0x05, 0x01,        // Usage Page (Generic Desktop)
            0x09, 0x06,        // Usage (Keyboard)
            (byte) 0xA1, 0x01, // Collection (Application)
            0x05, 0x07,        //   Usage Page (Keyboard/Keypad)
            0x19, (byte) 0xE0, //   Usage Minimum (224)
            0x29, (byte) 0xE7, //   Usage Maximum (231)
            0x15, 0x00,        //   Logical Minimum (0)
            0x25, 0x01,        //   Logical Maximum (1)
            0x75, 0x01,        //   Report Size (1)
            (byte) 0x95, 0x08, //   Report Count (8)
            (byte) 0x81, 0x02, //   Input (Data,Var,Abs) -- modifier byte
            (byte) 0x95, 0x01, //   Report Count (1)
            0x75, 0x08,        //   Report Size (8)
            (byte) 0x81, 0x01, //   Input (Const) -- reserved byte
            (byte) 0x95, 0x05, //   Report Count (5)
            0x75, 0x01,        //   Report Size (1)
            0x05, 0x08,        //   Usage Page (LEDs)
            0x19, 0x01,        //   Usage Minimum (1)
            0x29, 0x05,        //   Usage Maximum (5)
            (byte) 0x91, 0x02, //   Output (Data,Var,Abs) -- LEDs
            (byte) 0x95, 0x01, //   Report Count (1)
            0x75, 0x03,        //   Report Size (3)
            (byte) 0x91, 0x01, //   Output (Const)
            (byte) 0x95, 0x06, //   Report Count (6)
            0x75, 0x08,        //   Report Size (8)
            0x15, 0x00,        //   Logical Minimum (0)
            0x25, 0x65,        //   Logical Maximum (101)
            0x05, 0x07,        //   Usage Page (Keyboard/Keypad)
            0x19, 0x00,        //   Usage Minimum (0)
            0x29, 0x65,        //   Usage Maximum (101)
            (byte) 0x81, 0x00, //   Input (Data,Array) -- 6 key codes
            (byte) 0xC0        // End Collection
    };

    /** char -> {hidUsage, shift?1:0}, ISIRI 9147 positions. */
    private static final Map<Character, int[]> PERSIAN = buildPersianMap();

    private RandomAccessFile uhid;
    private boolean layoutReady;
    private boolean failed;
    private String failureReason = "";
    private long nextRetryMs;
    private boolean layoutsLogged;
    private static final long RETRY_AFTER_MS = 60000L;

    private static Map<Character, int[]> buildPersianMap() {
        Map<Character, int[]> m = new HashMap<Character, int[]>();
        // Rows of the standard Persian layout, left to right, with the
        // HID usage of the Latin key sharing that position.
        // Q W E R T Y U I O P [ ]
        putRow(m, "ضصثقفغعهخحجچ",
                new int[]{0x14, 0x1A, 0x08, 0x15, 0x17, 0x1C, 0x18, 0x0C, 0x12, 0x13, 0x2F, 0x30}, false);
        // A S D F G H J K L ; '
        putRow(m, "شسیبلاتنمکگ",
                new int[]{0x04, 0x16, 0x07, 0x09, 0x0A, 0x0B, 0x0D, 0x0E, 0x0F, 0x33, 0x34}, false);
        // Z X C V B N M ,
        putRow(m, "ظطزرذدپو",
                new int[]{0x1D, 0x1B, 0x06, 0x19, 0x05, 0x11, 0x10, 0x36}, false);
        // Shifted letters: آ=Shift+H ژ=Shift+C ؤ=Shift+A إ=Shift+G(approx أ)
        // ة=Shift+J ى=Shift+D ي(Arabic)=Shift+X ك(Arabic)=Shift+Z ئ=Shift+M
        put(m, 'آ', 0x0B, true);
        put(m, 'ژ', 0x06, true);
        put(m, 'ؤ', 0x04, true);
        put(m, 'أ', 0x0A, true);
        put(m, 'إ', 0x0A, true);
        put(m, 'ة', 0x0D, true);
        put(m, 'ى', 0x07, true);
        put(m, 'ي', 0x1B, true);
        put(m, 'ك', 0x1D, true);
        put(m, 'ئ', 0x10, true);
        put(m, 'ۀ', 0x0A, true);
        // ZWNJ (half-space) is Shift+Space on the standard layout.
        put(m, '‌', 0x2C, true);
        put(m, ' ', 0x2C, false);
        // Persian + Arabic-Indic digits on the number row.
        String faDigits = "۰۱۲۳۴۵۶۷۸۹";
        String arDigits = "٠١٢٣٤٥٦٧٨٩";
        int[] digitUsages = {0x27, 0x1E, 0x1F, 0x20, 0x21, 0x22, 0x23, 0x24, 0x25, 0x26};
        for (int i = 0; i < 10; i++) {
            put(m, faDigits.charAt(i), digitUsages[i], false);
            put(m, arDigits.charAt(i), digitUsages[i], false);
        }
        // Common punctuation in Persian text.
        put(m, '،', 0x17, true);   // Arabic comma = Shift+T
        put(m, '؛', 0x1C, true);   // Arabic semicolon = Shift+Y
        put(m, '؟', 0x38, true);   // Arabic question mark = Shift+/
        put(m, '.', 0x37, false);
        put(m, '/', 0x38, false);
        put(m, '-', 0x2D, false);
        put(m, 'ـ', 0x2D, true);   // tatweel = Shift+-
        return m;
    }

    private static void putRow(Map<Character, int[]> m, String chars, int[] usages, boolean shift) {
        for (int i = 0; i < chars.length() && i < usages.length; i++) {
            put(m, chars.charAt(i), usages[i], shift);
        }
    }

    private static void put(Map<Character, int[]> m, char c, int usage, boolean shift) {
        m.put(Character.valueOf(c), new int[]{usage, shift ? 1 : 0});
    }

    static boolean canType(String chunk) {
        for (int i = 0; i < chunk.length(); i++) {
            if (!PERSIAN.containsKey(Character.valueOf(chunk.charAt(i)))) return false;
        }
        return chunk.length() > 0;
    }

    /**
     * Types the chunk as real keystrokes. Returns false (without
     * typing anything) if UHID is unavailable, no Persian layout can
     * be selected, or any character has no layout position.
     */
    synchronized boolean type(String chunk) {
        if (!canType(chunk)) {
            ServerLog.log("[text-diag] UHID: chunk has characters outside Persian layout");
            return false;
        }
        if (!ensureReady()) return false;
        try {
            for (int i = 0; i < chunk.length(); i++) {
                int[] key = PERSIAN.get(Character.valueOf(chunk.charAt(i)));
                int modifier = key[1] == 1 ? MOD_LEFT_SHIFT : 0;
                sendReport(modifier, key[0]);
                sendReport(0, 0);
            }
            return true;
        } catch (Throwable error) {
            ServerLog.log("[text-diag] UHID typing failed: " + ServerLog.describe(error));
            closeLocked();
            failed = true;
            nextRetryMs = System.currentTimeMillis() + RETRY_AFTER_MS;
            failureReason = ServerLog.describe(error);
            return false;
        }
    }

    private boolean ensureReady() {
        if (layoutReady && uhid != null) return true;
        if (failed) {
            // Silent while cached: logging per keystroke chunk spams the
            // log and the caller batches the paste fallback instead.
            // One retry per minute in case layout enumeration was
            // transiently not ready (MIUI/HyperOS is slow to publish
            // layouts for a brand-new virtual device).
            if (System.currentTimeMillis() < nextRetryMs) return false;
            ServerLog.log("[text-diag] UHID retrying after failure: " + failureReason);
            failed = false;
            layoutsLogged = false;
        }
        try {
            File dev = new File("/dev/uhid");
            ServerLog.log("[text-diag] UHID /dev/uhid exists=" + dev.exists()
                    + " read=" + dev.canRead() + " write=" + dev.canWrite()
                    + " uid=" + android.os.Process.myUid()
                    + " groups=" + processGroups());
            uhid = new RandomAccessFile(dev, "rw");
            writeCreate();
            startDrainThread();
            ServerLog.log("[text-diag] UHID device created, selecting Persian layout");
            if (!selectPersianLayout()) {
                closeLocked();
                failed = true;
                nextRetryMs = System.currentTimeMillis() + RETRY_AFTER_MS;
                failureReason = "no Persian keyboard layout offered by Android";
                return false;
            }
            layoutReady = true;
            return true;
        } catch (Throwable error) {
            ServerLog.log("[text-diag] UHID create failed: " + ServerLog.describe(error));
            closeLocked();
            failed = true;
            nextRetryMs = System.currentTimeMillis() + RETRY_AFTER_MS;
            failureReason = ServerLog.describe(error);
            return false;
        }
    }

    private void writeCreate() throws Exception {
        // uhid_event { u32 type; create2 { name[128] phys[64] uniq[64]
        // u16 rd_size u16 bus u32 vendor u32 product u32 version
        // u32 country u8 rd_data[] } } packed, little-endian.
        byte[] buf = new byte[4 + 128 + 64 + 64 + 2 + 2 + 4 + 4 + 4 + 4
                + REPORT_DESCRIPTOR.length];
        int o = 0;
        o = put32(buf, o, UHID_CREATE2);
        byte[] name = DEVICE_NAME.getBytes("UTF-8");
        System.arraycopy(name, 0, buf, o, name.length);
        o += 128 + 64 + 64;
        o = put16(buf, o, REPORT_DESCRIPTOR.length);
        o = put16(buf, o, BUS_VIRTUAL);
        o = put32(buf, o, 0); // vendor 0: no vendor .kl can shadow Generic
        o = put32(buf, o, 0); // product
        o = put32(buf, o, 1); // version
        o = put32(buf, o, 0); // country
        System.arraycopy(REPORT_DESCRIPTOR, 0, buf, o, REPORT_DESCRIPTOR.length);
        uhid.write(buf);
    }

    private void sendReport(int modifier, int usage) throws Exception {
        // uhid_event { u32 type; input2 { u16 size; u8 data[8] } }
        byte[] buf = new byte[4 + 2 + 8];
        int o = put32(buf, 0, UHID_INPUT2);
        o = put16(buf, o, 8);
        buf[o] = (byte) modifier;
        buf[o + 1] = 0;
        buf[o + 2] = (byte) usage;
        uhid.write(buf);
    }

    private static int put16(byte[] buf, int o, int v) {
        buf[o] = (byte) v;
        buf[o + 1] = (byte) (v >> 8);
        return o + 2;
    }

    private static int put32(byte[] buf, int o, int v) {
        buf[o] = (byte) v;
        buf[o + 1] = (byte) (v >> 8);
        buf[o + 2] = (byte) (v >> 16);
        buf[o + 3] = (byte) (v >> 24);
        return o + 4;
    }

    /** Discard kernel->userspace events (LED output reports etc.). */
    private void startDrainThread() {
        final RandomAccessFile file = uhid;
        Thread t = new Thread(new Runnable() {
            @Override public void run() {
                byte[] buf = new byte[4096];
                try {
                    while (file.read(buf) > 0) {
                        // ignore UHID_OUTPUT / OPEN / CLOSE notifications
                    }
                } catch (Throwable ignored) {
                    // device destroyed / fd closed
                }
            }
        }, "phonect-uhid-drain");
        t.setDaemon(true);
        t.start();
    }

    /**
     * Finds our device and selects the Persian layout.
     *
     * Android 15 surface (AOSP InputManager): the old per-device APIs
     * (getKeyboardLayoutsForInputDevice / addKeyboardLayoutForInputDevice /
     * setCurrentKeyboardLayoutForInputDevice) are stubbed empty on the
     * client and absent on InputManagerGlobal -- exactly the Xiaomi log
     * (count=0, other methods not found). The live surfaces are:
     *   InputManager (Context INPUT_SERVICE) / IInputManager binder:
     *     getKeyboardLayouts(), getKeyboardLayout(descriptor),
     *     setKeyboardLayoutForInputDevice(identifier, userId, imeInfo,
     *                                     imeSubtype, descriptor),
     *     getKeyboardLayoutForInputDevice(identifier, userId, imeInfo,
     *                                     imeSubtype)
     * Layout choice is keyed by IME + subtype, so we set it for the
     * current IME's Persian subtype (and every enabled IME's Persian
     * subtype), then verify. Legacy add/setCurrent is kept only as a
     * fallback for older Android.
     */
    private boolean selectPersianLayout() {
        java.util.List<Object> targets = layoutTargets();
        Object global = inputManagerGlobal();
        if (global != null) targets.add(global);
        if (targets.isEmpty()) {
            ServerLog.log("[text-diag] UHID: no InputManager surface available");
            return false;
        }
        long deadline = System.currentTimeMillis() + 6000;
        Object identifier = null;
        java.util.List<String> descriptors = new java.util.ArrayList<String>();
        while (System.currentTimeMillis() < deadline && descriptors.isEmpty()) {
            for (Object t : targets) {
                if (identifier == null) identifier = findDeviceIdentifier(t);
                if (identifier != null) {
                    descriptors = findPersianLayouts(t, identifier);
                    if (!descriptors.isEmpty()) break;
                }
            }
            if (descriptors.isEmpty()) sleep(200);
        }
        if (identifier == null) {
            ServerLog.log("[text-diag] UHID: device not found in InputManager");
            return false;
        }
        if (descriptors.isEmpty()) {
            // No enumeration surface offered it; try known built-in
            // descriptor strings directly -- add/set may still accept
            // them even when enumeration is empty (new-settings-UI).
            descriptors.addAll(java.util.Arrays.asList(KNOWN_PERSIAN_DESCRIPTORS));
            ServerLog.log("[text-diag] UHID: enumeration empty, trying known descriptors directly");
        }
        java.util.List<Object[]> imeTargets = imeTargets();
        for (String descriptor : descriptors) {
            ServerLog.log("[text-diag] UHID: selecting layout " + descriptor);
            for (Object t : targets) {
                if (setLayoutNewApi(t, identifier, descriptor, imeTargets)
                        || setLayoutLegacy(t, identifier, descriptor)) {
                    sleep(250);
                    ServerLog.log("[text-diag] UHID: Persian layout active via "
                            + t.getClass().getName());
                    return true;
                }
            }
        }
        ServerLog.log("[text-diag] UHID: layout selection refused on all surfaces");
        return false;
    }

    private static final String[] KNOWN_PERSIAN_DESCRIPTORS = new String[]{
            "com.android.inputmethod.latin/com.android.inputmethod.latin.LatinIME/keyboard_layout_persian",
            "com.google.android.inputmethod.latin/com.android.inputmethod.latin.LatinIME/keyboard_layout_persian",
            "android/com.android.server.input.InputManagerService/keyboard_layout_persian",
            "keyboard_layout_persian",
    };

    /** InputManager client (context) + IInputManager binder, in order. */
    private java.util.List<Object> layoutTargets() {
        java.util.List<Object> out = new java.util.ArrayList<Object>();
        try {
            android.content.Context ctx = DisplayProbe.systemContext();
            if (ctx != null) {
                Object im = ctx.getSystemService(android.content.Context.INPUT_SERVICE);
                if (im != null) out.add(im);
            }
        } catch (Throwable error) {
            ServerLog.log("[text-diag] UHID: InputManager service failed "
                    + ServerLog.describe(error));
        }
        try {
            Class<?> sm = Class.forName("android.os.ServiceManager");
            Method get = sm.getDeclaredMethod("getService", String.class);
            get.setAccessible(true);
            Object binder = get.invoke(null, "input");
            if (binder != null) {
                Class<?> stub = Class.forName(
                        "android.hardware.input.IInputManager$Stub");
                Method asInterface = stub.getDeclaredMethod("asInterface",
                        Class.forName("android.os.IBinder"));
                asInterface.setAccessible(true);
                Object svc = asInterface.invoke(null, binder);
                if (svc != null) out.add(svc);
            }
        } catch (Throwable error) {
            ServerLog.log("[text-diag] UHID: IInputManager binder failed "
                    + ServerLog.describe(error));
        }
        return out;
    }

    /** New IME-scoped API; true only when verified current. */
    private boolean setLayoutNewApi(Object im, Object identifier,
                                    String descriptor,
                                    java.util.List<Object[]> imeTargets) {
        boolean anySet = false;
        for (Object[] target : imeTargets) {
            Object imeInfo = target[0];
            Object subtype = target[1];
            boolean ok = invoke(im, "setKeyboardLayoutForInputDevice",
                    identifier, Integer.valueOf(0), imeInfo, subtype, descriptor);
            if (ok) anySet = true;
            if (ok && verifyNewApi(im, identifier, descriptor, imeInfo, subtype)) {
                return true;
            }
        }
        // Set accepted but verification surface differs: give EventHub a
        // moment and accept if a re-read shows it, else report failure so
        // another descriptor/surface is tried rather than typing wrong.
        if (anySet) {
            sleep(400);
            for (Object[] target : imeTargets) {
                if (verifyNewApi(im, identifier, descriptor, target[0], target[1])) {
                    return true;
                }
            }
            ServerLog.log("[text-diag] UHID: setKeyboardLayoutForInputDevice accepted"
                    + " but not verified current for " + descriptor);
        }
        return false;
    }

    private boolean verifyNewApi(Object im, Object identifier, String descriptor,
                                 Object imeInfo, Object subtype) {
        Object result = invokeResult(im, "getKeyboardLayoutForInputDevice",
                identifier, Integer.valueOf(0), imeInfo, subtype);
        if (result == null || result == INVOKE_FAILED
                || Boolean.TRUE.equals(result)) return false;
        if (descriptor.equals(result)) return true;
        for (String getter : new String[]{"getKeyboardLayoutDescriptor",
                "getDescriptor", "getLayoutDescriptor", "getSelectedLayoutDescriptor"}) {
            String value = stringMethod(result, getter);
            if (descriptor.equals(value)) return true;
        }
        String text = String.valueOf(result);
        return text.contains(descriptor);
    }

    /** Pre-Android-14 legacy API, fallback only. */
    private boolean setLayoutLegacy(Object im, Object identifier, String descriptor) {
        for (int attempt = 1; attempt <= 2; attempt++) {
            invoke(im, "addKeyboardLayoutForInputDevice", identifier, descriptor);
            if (!invoke(im, "setCurrentKeyboardLayoutForInputDevice",
                    identifier, descriptor)) {
                sleep(300);
                continue;
            }
            long deadline = System.currentTimeMillis() + 1500;
            while (System.currentTimeMillis() < deadline) {
                Object current = invokeResult(im,
                        "getCurrentKeyboardLayoutForInputDevice", identifier);
                if (descriptor.equals(current)) return true;
                sleep(120);
            }
            return false;
        }
        return false;
    }

    /**
     * {imeInfo, subtype} pairs to set the layout for: current IME first
     * (its Persian subtype, then current subtype), then every enabled
     * IME's Persian subtype. Falls back to {firstIme, null}.
     */
    private java.util.List<Object[]> imeTargets() {
        java.util.List<Object[]> out = new java.util.ArrayList<Object[]>();
        try {
            android.content.Context ctx = DisplayProbe.systemContext();
            if (ctx == null) return out;
            Object imm = ctx.getSystemService(
                    android.content.Context.INPUT_METHOD_SERVICE);
            if (imm == null) return out;
            String currentImeId = null;
            try {
                currentImeId = android.provider.Settings.Secure.getString(
                        ctx.getContentResolver(),
                        android.provider.Settings.Secure.DEFAULT_INPUT_METHOD);
            } catch (Throwable ignored) {
            }
            Object currentSubtype = invokeResult(imm, "getCurrentInputMethodSubtype");
            if (currentSubtype == INVOKE_FAILED
                    || Boolean.TRUE.equals(currentSubtype)) currentSubtype = null;
            Object list = invokeResult(imm, "getEnabledInputMethodList");
            java.util.List<Object> imes = toList(list);
            if (imes.isEmpty()) {
                imes = toList(invokeResult(imm, "getInputMethodList"));
            }
            Object first = null;
            for (Object ime : imes) {
                if (first == null) first = ime;
                String id = stringMethod(ime, "getId");
                boolean isCurrent = id.length() > 0 && id.equals(currentImeId);
                java.util.List<Object> subtypes = toList(invokeResult(imm,
                        "getEnabledInputMethodSubtypeList", ime, Boolean.TRUE));
                for (Object subtype : subtypes) {
                    String tag = stringMethod(subtype, "getLanguageTag");
                    String locale = stringMethod(subtype, "getLocale");
                    if (isPersian(tag + " " + locale)) {
                        Object[] pair = new Object[]{ime, subtype};
                        if (isCurrent) out.add(0, pair); else out.add(pair);
                    }
                }
                if (isCurrent && currentSubtype != null) {
                    out.add(0, new Object[]{ime, currentSubtype});
                }
            }
            if (out.isEmpty() && first != null) {
                out.add(new Object[]{first, currentSubtype});
            }
            ServerLog.log("[text-diag] UHID: ime targets=" + out.size()
                    + " currentIme=" + currentImeId);
        } catch (Throwable error) {
            ServerLog.log("[text-diag] UHID: imeTargets failed "
                    + ServerLog.describe(error));
        }
        return out;
    }

    private static java.util.List<Object> toList(Object value) {
        java.util.List<Object> out = new java.util.ArrayList<Object>();
        if (value == null || value == INVOKE_FAILED
                || Boolean.TRUE.equals(value)) return out;
        if (value.getClass().isArray()) {
            int len = java.lang.reflect.Array.getLength(value);
            for (int i = 0; i < len; i++) {
                out.add(java.lang.reflect.Array.get(value, i));
            }
        } else if (value instanceof java.util.Collection) {
            out.addAll((java.util.Collection<?>) value);
        }
        return out;
    }

    private static boolean isPersian(String haystack) {
        String hay = (" " + haystack + " ").toLowerCase();
        return hay.contains("persian") || hay.contains("farsi")
                || hay.contains("isiri") || hay.contains("فارسی")
                || hay.contains(" fa ") || hay.contains("fa_ir")
                || hay.contains("fa-ir") || hay.contains("_fa")
                || hay.contains("/fa");
    }

    private Object findDeviceIdentifier(Object im) {
        try {
            Method ids = im.getClass().getMethod("getInputDeviceIds");
            int[] deviceIds = (int[]) ids.invoke(im);
            Method get = im.getClass().getMethod("getInputDevice", int.class);
            Object best = null;
            int bestId = -1;
            for (int id : deviceIds) {
                Object device = get.invoke(im, Integer.valueOf(id));
                if (device == null) continue;
                String name = String.valueOf(
                        device.getClass().getMethod("getName").invoke(device));
                int vendor = intMethod(device, "getVendorId");
                int product = intMethod(device, "getProductId");
                int sources = intMethod(device, "getSources");
                boolean ours = DEVICE_NAME.equals(name)
                        || (name.contains("Phonect") && vendor == 0 && product == 0);
                if (ours && id > bestId) {
                    best = device;
                    bestId = id;
                    ServerLog.log("[text-diag] UHID device id=" + id + " name=" + name
                            + " vendor=" + vendor + " product=" + product
                            + " sources=0x" + Integer.toHexString(sources)
                            + " keyboardType=" + intMethod(device, "getKeyboardType")
                            + " virtual=" + boolMethod(device, "isVirtual"));
                }
            }
            if (best != null) {
                return best.getClass().getMethod("getIdentifier").invoke(best);
            }
        } catch (Throwable error) {
            ServerLog.log("[text-diag] UHID: device scan failed "
                    + ServerLog.describe(error));
        }
        return null;
    }

    private static int intMethod(Object target, String name) {
        try {
            Object v = target.getClass().getMethod(name).invoke(target);
            return v instanceof Number ? ((Number) v).intValue() : -1;
        } catch (Throwable ignored) {
            return -1;
        }
    }

    private static boolean boolMethod(Object target, String name) {
        try {
            Object v = target.getClass().getMethod(name).invoke(target);
            return Boolean.TRUE.equals(v);
        } catch (Throwable ignored) {
            return false;
        }
    }

    /**
     * Persian layout descriptors from the live Android 15 surfaces:
     * getKeyboardLayouts() / getKeyboardLayoutDescriptors() on
     * InputManager or the IInputManager binder, legacy per-device list,
     * then known descriptors verified via getKeyboardLayout().
     */
    private java.util.List<String> findPersianLayouts(Object im, Object identifier) {
        java.util.List<String> out = new java.util.ArrayList<String>();
        String found = scanLayouts(invokeResult(im, "getKeyboardLayouts"),
                "getKeyboardLayouts");
        if (found != null) out.add(found);
        found = scanLayouts(invokeResult(im, "getKeyboardLayoutDescriptors"),
                "getKeyboardLayoutDescriptors");
        if (found != null && !out.contains(found)) out.add(found);
        found = scanLayouts(invokeResult(im,
                "getKeyboardLayoutsForInputDevice", identifier),
                "getKeyboardLayoutsForInputDevice");
        if (found != null && !out.contains(found)) out.add(found);
        if (!out.isEmpty()) return out;
        for (String candidate : KNOWN_PERSIAN_DESCRIPTORS) {
            Object layout = invokeResult(im, "getKeyboardLayout", candidate);
            if (layout != null && layout != INVOKE_FAILED
                    && !Boolean.TRUE.equals(layout)) {
                ServerLog.log("[text-diag] UHID: known descriptor verified " + candidate);
                out.add(candidate);
            }
        }
        return out;
    }

    private String scanLayouts(Object layouts, String source) {
        if (layouts == null || layouts == INVOKE_FAILED
                || Boolean.TRUE.equals(layouts)) {
            if (!layoutsLogged) {
                ServerLog.log("[text-diag] UHID: " + source + " returned none");
            }
            return null;
        }
        java.util.List<Object> items = new java.util.ArrayList<Object>();
        if (layouts.getClass().isArray()) {
            int len = java.lang.reflect.Array.getLength(layouts);
            for (int i = 0; i < len; i++) {
                items.add(java.lang.reflect.Array.get(layouts, i));
            }
        } else if (layouts instanceof java.util.Collection) {
            items.addAll((java.util.Collection<?>) layouts);
        }
        if (!layoutsLogged) {
            ServerLog.log("[text-diag] UHID: " + source + " count=" + items.size());
        }
        StringBuilder seen = new StringBuilder();
        for (Object layout : items) {
            if (layout == null) continue;
            String desc;
            String label = "";
            String tag = "";
            if (layout instanceof String) {
                desc = (String) layout;
            } else {
                desc = stringMethod(layout, "getDescriptor");
                label = stringMethod(layout, "getLabel");
                tag = stringMethod(layout, "getLanguageTag");
            }
            if (desc == null || desc.length() == 0) continue;
            seen.append(desc).append(' ');
            String hay = (desc + " " + label + " " + tag).toLowerCase();
            // Descriptor forms: keyboard_layout_persian, .../fa, fa_IR,
            // fa-IR, ISIRI; label may be localized Persian script.
            if (isPersian(hay)) {
                return desc;
            }
        }
        if (seen.length() > 0 && !layoutsLogged) {
            layoutsLogged = true;
            ServerLog.log("[text-diag] UHID: layouts offered (" + source + "): " + seen);
        }
        return null;
    }

    private static String stringMethod(Object target, String name) {
        try {
            Object v = target.getClass().getMethod(name).invoke(target);
            return v == null ? "" : String.valueOf(v);
        } catch (Throwable ignored) {
            return "";
        }
    }

    private Object inputManagerGlobal() {
        try {
            Class<?> clazz = Class.forName("android.hardware.input.InputManagerGlobal");
            Method getInstance = clazz.getDeclaredMethod("getInstance");
            getInstance.setAccessible(true);
            return getInstance.invoke(null);
        } catch (Throwable ignored) {
            return null;
        }
    }

    private boolean invoke(Object target, String name, Object... args) {
        Object result = invokeResult(target, name, args);
        // A Boolean.FALSE return (e.g. layout selection refused) is a
        // failure too, not just a thrown exception.
        return result != INVOKE_FAILED && !Boolean.FALSE.equals(result);
    }

    private static final Object INVOKE_FAILED = new Object();

    private Object invokeResult(Object target, String name, Object... args) {
        try {
            Throwable lastError = null;
            java.util.List<Method> methods = new java.util.ArrayList<Method>(
                    java.util.Arrays.asList(target.getClass().getMethods()));
            for (Class<?> c = target.getClass(); c != null; c = c.getSuperclass()) {
                methods.addAll(java.util.Arrays.asList(c.getDeclaredMethods()));
            }
            for (Method m : methods) {
                if (!m.getName().equals(name)
                        || m.getParameterTypes().length != args.length) continue;
                // Arity alone can pick the wrong overload on OEM builds;
                // only call signatures whose types accept our arguments.
                boolean compatible = true;
                Class<?>[] types = m.getParameterTypes();
                for (int i = 0; i < types.length; i++) {
                    if (args[i] != null && !types[i].isInstance(args[i])
                            && !isPrimitiveWrapper(types[i], args[i])) {
                        compatible = false;
                        break;
                    }
                }
                if (!compatible) continue;
                try {
                    m.setAccessible(true);
                    Object result = m.invoke(target, args);
                    return result == null ? Boolean.TRUE : result;
                } catch (Throwable error) {
                    lastError = error;
                }
            }
            if (lastError != null) throw lastError;
            ServerLog.log("[text-diag] UHID: method not found " + name);
            return INVOKE_FAILED;
        } catch (Throwable error) {
            ServerLog.log("[text-diag] UHID: " + name + " failed "
                    + ServerLog.describe(error));
            return INVOKE_FAILED;
        }
    }

    private static boolean isPrimitiveWrapper(Class<?> type, Object arg) {
        return (type == int.class && arg instanceof Integer)
                || (type == boolean.class && arg instanceof Boolean)
                || (type == long.class && arg instanceof Long);
    }

    String failureReason() {
        return failureReason;
    }

    private static String processGroups() {
        try {
            java.io.BufferedReader reader = new java.io.BufferedReader(
                    new java.io.FileReader("/proc/self/status"));
            try {
                String line;
                while ((line = reader.readLine()) != null) {
                    if (line.startsWith("Groups:")) return line.substring(7).trim();
                }
            } finally {
                reader.close();
            }
        } catch (Throwable ignored) {
        }
        return "?";
    }

    private static void sleep(long ms) {
        try {
            Thread.sleep(ms);
        } catch (InterruptedException ignored) {
            Thread.currentThread().interrupt();
        }
    }

    synchronized void close() {
        closeLocked();
        layoutReady = false;
    }

    private void closeLocked() {
        if (uhid != null) {
            try {
                byte[] buf = new byte[4];
                put32(buf, 0, UHID_DESTROY);
                uhid.write(buf);
            } catch (Throwable ignored) {
            }
            try {
                uhid.close();
            } catch (Throwable ignored) {
            }
            uhid = null;
        }
        layoutReady = false;
    }
}
