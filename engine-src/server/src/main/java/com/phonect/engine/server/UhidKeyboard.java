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
     * Finds our device in InputManager, enumerates its keyboard
     * layouts, selects the Persian/Farsi one and waits until Android
     * reports it current (reconfiguration is asynchronous).
     */
    private boolean selectPersianLayout() {
        Object im = inputManagerGlobal();
        if (im == null) {
            ServerLog.log("[text-diag] UHID: InputManagerGlobal unavailable");
            return false;
        }
        long deadline = System.currentTimeMillis() + 6000;
        Object identifier = null;
        String descriptor = null;
        while (System.currentTimeMillis() < deadline && descriptor == null) {
            identifier = findDeviceIdentifier(im);
            if (identifier != null) {
                descriptor = findPersianLayout(im, identifier);
            }
            if (descriptor == null) sleep(150);
        }
        if (identifier == null || descriptor == null) {
            ServerLog.log("[text-diag] UHID: device/layout not found identifier="
                    + identifier + " descriptor=" + descriptor);
            return false;
        }
        ServerLog.log("[text-diag] UHID: selecting layout " + descriptor);
        // Variants across Android/OEM builds: some need the layout added
        // first, some refuse add but accept set, some only apply on a
        // second set after EventHub reconfigures. Try add+set, then
        // set alone, up to 3 rounds, checking current each time.
        boolean setOk = false;
        for (int attempt = 1; attempt <= 3 && !setOk; attempt++) {
            invoke(im, "addKeyboardLayoutForInputDevice", identifier, descriptor);
            setOk = invoke(im, "setCurrentKeyboardLayoutForInputDevice", identifier, descriptor);
            if (!setOk) {
                setOk = invoke(im, "setCurrentKeyboardLayoutForInputDevice", identifier, descriptor);
            }
            if (!setOk) sleep(400);
        }
        if (!setOk) {
            ServerLog.log("[text-diag] UHID: setCurrentKeyboardLayout refused after retries");
            return false;
        }
        // Wait for the layout to actually become current.
        deadline = System.currentTimeMillis() + 2000;
        while (System.currentTimeMillis() < deadline) {
            Object current = invokeResult(im,
                    "getCurrentKeyboardLayoutForInputDevice", identifier);
            if (descriptor.equals(current)) {
                sleep(250); // let EventHub finish reconfiguring the device
                ServerLog.log("[text-diag] UHID: Persian layout active");
                return true;
            }
            sleep(120);
        }
        ServerLog.log("[text-diag] UHID: layout did not become current in time");
        return false;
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
     * Finds the Persian layout descriptor. The per-device list can be
     * empty for a brand-new virtual device (seen on Xiaomi: identifier
     * found, descriptor null) even though the layout exists system
     * wide, so fall through every enumeration surface Android offers:
     * per-device layouts, all layouts, descriptor lists, and finally
     * known built-in descriptor candidates verified via
     * getKeyboardLayout.
     */
    private String findPersianLayout(Object im, Object identifier) {
        String found = scanLayouts(invokeResult(im,
                "getKeyboardLayoutsForInputDevice", identifier),
                "getKeyboardLayoutsForInputDevice");
        if (found != null) return found;
        found = scanLayouts(invokeResult(im, "getKeyboardLayouts"),
                "getKeyboardLayouts");
        if (found != null) return found;
        found = scanLayouts(invokeResult(im,
                "getKeyboardLayoutDescriptorsForInputDevice", identifier),
                "getKeyboardLayoutDescriptorsForInputDevice");
        if (found != null) return found;
        found = scanLayouts(invokeResult(im, "getKeyboardLayoutDescriptors"),
                "getKeyboardLayoutDescriptors");
        if (found != null) return found;
        String[] candidates = new String[]{
                "android/com.android.server.input.InputManagerService/keyboard_layout_persian",
                "com.android.inputmethod.latin/com.android.inputmethod.latin.LatinIME/keyboard_layout_persian",
                "keyboard_layout_persian",
        };
        for (String candidate : candidates) {
            Object layout = invokeResult(im, "getKeyboardLayout", candidate);
            if (layout != null && layout != INVOKE_FAILED
                    && !Boolean.TRUE.equals(layout)) {
                ServerLog.log("[text-diag] UHID: known descriptor verified " + candidate);
                return candidate;
            }
        }
        return null;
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
            if (hay.contains("persian") || hay.contains("farsi")
                    || hay.contains("isiri") || hay.contains("فارسی")
                    || hay.contains("_fa") || hay.contains("/fa")
                    || hay.contains("fa_ir") || hay.contains("fa-ir")
                    || hay.contains(" fa ") || hay.endsWith(" fa")) {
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

    private boolean invoke(Object target, String name, Object a, Object b) {
        Object result = invokeResult(target, name, a, b);
        // A Boolean.FALSE return (e.g. layout selection refused) is a
        // failure too, not just a thrown exception.
        return result != INVOKE_FAILED && !Boolean.FALSE.equals(result);
    }

    private static final Object INVOKE_FAILED = new Object();

    private Object invokeResult(Object target, String name, Object... args) {
        try {
            Throwable lastError = null;
            for (Method m : target.getClass().getMethods()) {
                if (!m.getName().equals(name)
                        || m.getParameterTypes().length != args.length) continue;
                // Arity alone can pick the wrong overload on OEM builds;
                // only call signatures whose types accept our arguments.
                boolean compatible = true;
                Class<?>[] types = m.getParameterTypes();
                for (int i = 0; i < types.length; i++) {
                    if (args[i] != null && !types[i].isInstance(args[i])) {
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
