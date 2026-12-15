package com.phonect.engine.server;

import android.content.Context;
import android.graphics.Point;
import android.hardware.display.DisplayManager;
import android.util.DisplayMetrics;
import android.view.Display;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.lang.reflect.Method;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Finds the main display's current size and density.
 *
 * <p>Primary route is the platform display service reached through the
 * system context (this process runs as the shell user via
 * {@code app_process}, so there is no application context of our own; the
 * system context is obtained reflectively from the activity thread
 * machinery, which is the documented shape of a shell process). That route
 * reports the size in the current orientation, which is what makes
 * rotation detection possible.</p>
 *
 * <p>Fallbacks, in order: parsing {@code wm size} output (natural
 * orientation only, so rotation will not be noticed on that path), then a
 * fixed 1080x2400 guess so the encoder can still start.</p>
 */
final class DisplayProbe {
    static final class Result {
        final int width;
        final int height;
        final int densityDpi;
        final String source;

        Result(int width, int height, int densityDpi, String source) {
            this.width = width;
            this.height = height;
            this.densityDpi = densityDpi;
            this.source = source;
        }

        boolean sameSize(Result other) {
            return other != null && width == other.width && height == other.height;
        }

        @Override
        public String toString() {
            return width + "x" + height + "@" + densityDpi + "dpi via " + source;
        }
    }

    private static final int FALLBACK_WIDTH = 1080;
    private static final int FALLBACK_HEIGHT = 2400;
    private static final int FALLBACK_DENSITY = 320;
    private static final Pattern WM_SIZE =
            Pattern.compile("(Physical|Override) size:\\s*(\\d+)x(\\d+)");

    private static volatile Context systemContext;
    private static volatile boolean contextFailureLogged;
    private static volatile boolean serviceFailureLogged;
    private static volatile boolean wmFailureLogged;

    private Result lastWmResult;
    private long lastWmProbeMs;

    /** Current display size; never returns null. */
    synchronized Result probe() {
        Result fromService = probeDisplayService();
        if (fromService != null) {
            return fromService;
        }
        Result fromWm = probeWmSize();
        if (fromWm != null) {
            return fromWm;
        }
        return new Result(FALLBACK_WIDTH, FALLBACK_HEIGHT, FALLBACK_DENSITY,
                "built-in fallback");
    }

    private Result probeDisplayService() {
        try {
            Context context = systemContext();
            if (context == null) {
                return null;
            }
            Object service = context.getSystemService(Context.DISPLAY_SERVICE);
            if (!(service instanceof DisplayManager)) {
                return null;
            }
            Display display = ((DisplayManager) service).getDisplay(Display.DEFAULT_DISPLAY);
            if (display == null) {
                return null;
            }
            Point size = new Point();
            display.getRealSize(size);
            DisplayMetrics metrics = new DisplayMetrics();
            display.getRealMetrics(metrics);
            int density = metrics.densityDpi > 0 ? metrics.densityDpi : FALLBACK_DENSITY;
            if (size.x > 0 && size.y > 0) {
                return new Result(size.x, size.y, density, "DisplayManager");
            }
            if (metrics.widthPixels > 0 && metrics.heightPixels > 0) {
                return new Result(metrics.widthPixels, metrics.heightPixels,
                        density, "DisplayManager metrics");
            }
        } catch (Throwable error) {
            if (!serviceFailureLogged) {
                serviceFailureLogged = true;
                ServerLog.log("display service probe failed: " + ServerLog.describe(error));
            }
        }
        return null;
    }

    private Result probeWmSize() {
        long now = System.currentTimeMillis();
        // Spawning a process every poll tick is wasteful; the size cannot
        // change faster than a human can rotate the phone anyway.
        if (lastWmResult != null && now - lastWmProbeMs < 2000) {
            return lastWmResult;
        }
        lastWmProbeMs = now;
        Process process = null;
        try {
            process = Runtime.getRuntime().exec(new String[]{"wm", "size"});
            BufferedReader reader = new BufferedReader(
                    new InputStreamReader(process.getInputStream(), "UTF-8"));
            Result physical = null;
            Result override = null;
            String line;
            while ((line = reader.readLine()) != null) {
                Matcher matcher = WM_SIZE.matcher(line);
                if (matcher.find()) {
                    int width = Integer.parseInt(matcher.group(2));
                    int height = Integer.parseInt(matcher.group(3));
                    Result parsed = new Result(width, height, FALLBACK_DENSITY, "wm size");
                    if ("Override".equals(matcher.group(1))) {
                        override = parsed;
                    } else {
                        physical = parsed;
                    }
                }
            }
            process.waitFor();
            // An override size is the effective size the window manager uses.
            lastWmResult = override != null ? override : physical;
            return lastWmResult;
        } catch (Throwable error) {
            if (!wmFailureLogged) {
                wmFailureLogged = true;
                ServerLog.log("wm size probe failed: " + ServerLog.describe(error));
            }
            return null;
        } finally {
            if (process != null) {
                process.destroy();
            }
        }
    }

    /**
     * The system context, obtained reflectively. A shell {@code app_process}
     * has no application of its own; the activity thread object is the
     * platform's entry point to system services in such a process. The
     * result is cached: it stays valid for the life of the process.
     */
    static Context systemContext() {
        Context cached = systemContext;
        if (cached != null) {
            return cached;
        }
        synchronized (DisplayProbe.class) {
            if (systemContext != null) {
                return systemContext;
            }
            Context found = lookupSystemContext();
            if (found != null) {
                systemContext = found;
            } else if (!contextFailureLogged) {
                contextFailureLogged = true;
                ServerLog.log("could not obtain system context; "
                        + "display-service routes will be unavailable");
            }
            return found;
        }
    }

    private static Context lookupSystemContext() {
        try {
            Class<?> activityThread = Class.forName("android.app.ActivityThread");
            Object thread = null;
            try {
                Method current = activityThread.getDeclaredMethod("currentActivityThread");
                current.setAccessible(true);
                thread = current.invoke(null);
            } catch (Throwable ignored) {
                // Fall through to systemMain below.
            }
            if (thread == null) {
                // Bootstraps the activity thread (and its looper) the way a
                // system process does. Only attempted when no thread exists.
                Method systemMain = activityThread.getDeclaredMethod("systemMain");
                systemMain.setAccessible(true);
                thread = systemMain.invoke(null);
            }
            if (thread == null) {
                return null;
            }
            Method getSystemContext = activityThread.getDeclaredMethod("getSystemContext");
            getSystemContext.setAccessible(true);
            Object context = getSystemContext.invoke(thread);
            return context instanceof Context ? (Context) context : null;
        } catch (Throwable error) {
            ServerLog.log("system context lookup failed: " + ServerLog.describe(error));
            return null;
        }
    }
}
