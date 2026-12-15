package com.phonect.engine.server;

/**
 * Command line options for the phonect device server.
 *
 * <p>Arguments are {@code key=value} pairs, for example
 * {@code port=27183 maxSize=1280 bitRate=8000000 fps=60}. A single bare
 * number is also accepted and treated as the port, which keeps manual
 * {@code app_process} invocations short. Unknown keys are reported and
 * ignored rather than aborting startup: a host that passes a newer option
 * should still get a working stream from an older server build.</p>
 */
final class Options {
    static final int DEFAULT_PORT = 27183;
    static final int DEFAULT_MAX_SIZE = 1280;
    static final int DEFAULT_BIT_RATE = 8000000;
    static final int DEFAULT_FPS = 60;

    final int port;
    /** Cap for the long edge of the encoded picture; 0 means no cap. */
    final int maxSize;
    final int bitRate;
    final int fps;

    private Options(int port, int maxSize, int bitRate, int fps) {
        this.port = port;
        this.maxSize = maxSize;
        this.bitRate = bitRate;
        this.fps = fps;
    }

    static Options parse(String[] args) {
        int port = DEFAULT_PORT;
        int maxSize = DEFAULT_MAX_SIZE;
        int bitRate = DEFAULT_BIT_RATE;
        int fps = DEFAULT_FPS;

        if (args != null) {
            for (String arg : args) {
                if (arg == null || arg.length() == 0) {
                    continue;
                }
                String text = arg.startsWith("--") ? arg.substring(2) : arg;
                int eq = text.indexOf('=');
                if (eq < 0) {
                    Integer bare = parseInt(text);
                    if (bare != null) {
                        port = bare.intValue();
                    } else {
                        ServerLog.stdout("ignoring unrecognised argument: " + arg);
                    }
                    continue;
                }
                String key = text.substring(0, eq).trim();
                String value = text.substring(eq + 1).trim();
                Integer number = parseInt(value);
                if (number == null) {
                    ServerLog.stdout("ignoring non-numeric value for " + key + ": " + value);
                    continue;
                }
                if ("port".equals(key)) {
                    port = number.intValue();
                } else if ("maxSize".equals(key) || "max_size".equals(key)) {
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

        // Clamp to ranges the encoder and socket layers can actually honour.
        port = clamp(port, 1, 65535, DEFAULT_PORT);
        if (maxSize != 0) {
            maxSize = clamp(maxSize, 160, 8192, DEFAULT_MAX_SIZE);
        }
        bitRate = clamp(bitRate, 100000, 100000000, DEFAULT_BIT_RATE);
        fps = clamp(fps, 1, 120, DEFAULT_FPS);
        return new Options(port, maxSize, bitRate, fps);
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
        return "port=" + port + " maxSize=" + maxSize
                + " bitRate=" + bitRate + " fps=" + fps;
    }
}
