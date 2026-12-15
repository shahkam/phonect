package com.phonect.engine.server;

/**
 * Command line options for the phonect device server.
 *
 * <p>Arguments are {@code key=value} pairs, for example
 * {@code socket=phonect_0123abcd tunnelForward=false maxSize=1280
 * bitRate=8000000 fps=60}. The host connection rides an abstract
 * local socket with a per-session name — never a fixed TCP port,
 * so a leftover server can never collide with a new session.
 * With {@code tunnelForward=false} (the normal {@code adb reverse}
 * setup) this server connects out to the host; with {@code true}
 * ({@code adb forward} fallback) it listens and accepts. Unknown
 * keys are reported and ignored rather than aborting startup: a
 * host that passes a newer option should still get a working
 * stream from an older server build.</p>
 */
final class Options {
    static final String DEFAULT_SOCKET_NAME = "phonect";
    static final int DEFAULT_MAX_SIZE = 1280;
    static final int DEFAULT_BIT_RATE = 8000000;
    static final int DEFAULT_FPS = 60;

    /** Abstract local socket name for the host connection. */
    final String socketName;
    /** True: listen+accept (adb forward). False: connect out (adb reverse). */
    final boolean tunnelForward;
    /** Cap for the long edge of the encoded picture; 0 means no cap. */
    final int maxSize;
    final int bitRate;
    final int fps;
    final boolean audio;
    final boolean clipboard;

    private Options(String socketName, boolean tunnelForward,
                    int maxSize, int bitRate, int fps, boolean audio, boolean clipboard) {
        this.socketName = socketName;
        this.tunnelForward = tunnelForward;
        this.maxSize = maxSize;
        this.bitRate = bitRate;
        this.fps = fps;
        this.audio = audio;
        this.clipboard = clipboard;
    }

    static Options parse(String[] args) {
        String socketName = DEFAULT_SOCKET_NAME;
        boolean tunnelForward = false;
        int maxSize = DEFAULT_MAX_SIZE;
        int bitRate = DEFAULT_BIT_RATE;
        int fps = DEFAULT_FPS;
        boolean audio = true;
        boolean clipboard = true;

        if (args != null) {
            for (String arg : args) {
                if (arg == null || arg.length() == 0) {
                    continue;
                }
                String text = arg.startsWith("--") ? arg.substring(2) : arg;
                int eq = text.indexOf('=');
                if (eq < 0) {
                    ServerLog.stdout("ignoring unrecognised argument: " + arg);
                    continue;
                }
                String key = text.substring(0, eq).trim();
                String value = text.substring(eq + 1).trim();
                if ("socket".equals(key)) {
                    if (isValidSocketName(value)) {
                        socketName = value;
                    } else {
                        ServerLog.stdout("ignoring invalid socket name: " + value);
                    }
                    continue;
                }
                if ("tunnelForward".equals(key) || "tunnel_forward".equals(key)) {
                    tunnelForward = "true".equalsIgnoreCase(value);
                    continue;
                }
                if ("audio".equals(key)) {
                    audio = !"false".equalsIgnoreCase(value) && !"0".equals(value);
                    continue;
                }
                if ("clipboard".equals(key)) {
                    clipboard = !"false".equalsIgnoreCase(value) && !"0".equals(value);
                    continue;
                }
                Integer number = parseInt(value);
                if (number == null) {
                    ServerLog.stdout("ignoring non-numeric value for " + key + ": " + value);
                    continue;
                }
                if ("maxSize".equals(key) || "max_size".equals(key)) {
                    maxSize = number.intValue();
                } else if ("bitRate".equals(key) || "bit_rate".equals(key)
                        || "bitrate".equals(key)) {
                    bitRate = number.intValue();
                } else if ("fps".equals(key) || "frameRate".equals(key)) {
                    fps = number.intValue();
                } else {
                    ServerLog.stdout("ignoring unknown option: " + key);
                }
            }
        }

        // Clamp to ranges the encoder can actually honour.
        if (maxSize != 0) {
            maxSize = clamp(maxSize, 160, 8192, DEFAULT_MAX_SIZE);
        }
        bitRate = clamp(bitRate, 100000, 100000000, DEFAULT_BIT_RATE);
        fps = clamp(fps, 1, 120, DEFAULT_FPS);
        return new Options(socketName, tunnelForward, maxSize, bitRate, fps, audio, clipboard);
    }

    private static boolean isValidSocketName(String value) {
        if (value == null || value.length() == 0 || value.length() > 64) {
            return false;
        }
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            boolean ok = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z')
                    || (c >= '0' && c <= '9') || c == '_' || c == '-' || c == '.';
            if (!ok) {
                return false;
            }
        }
        return true;
    }

    private static Integer parseInt(String text) {
        try {
            return Integer.valueOf(text.trim());
        } catch (NumberFormatException e) {
            return null;
        }
    }

    private static int clamp(int value, int min, int max, int fallback) {
        if (value < min) {
            return value <= 0 ? fallback : min;
        }
        return Math.min(value, max);
    }

    /**
     * Encoder dimensions for a display of the given size: aspect preserved,
     * long edge capped at {@link #maxSize}, both edges even (H.264 macroblock
     * geometry; several hardware encoders reject odd sizes outright).
     *
     * @return {@code [width, height]}
     */
    int[] encoderSize(int displayWidth, int displayHeight) {
        int width = Math.max(2, displayWidth);
        int height = Math.max(2, displayHeight);
        int longEdge = Math.max(width, height);
        if (maxSize > 0 && longEdge > maxSize) {
            double scale = (double) maxSize / (double) longEdge;
            width = (int) Math.round(width * scale);
            height = (int) Math.round(height * scale);
        }
        return new int[]{even(width), even(height)};
    }

    private static int even(int value) {
        int result = value & ~1;
        return Math.max(2, result);
    }

    @Override
    public String toString() {
        return "socket=" + socketName + " tunnelForward=" + tunnelForward
                + " maxSize=" + maxSize + " bitRate=" + bitRate + " fps=" + fps + " audio=" + audio + " clipboard=" + clipboard;
    }
}
