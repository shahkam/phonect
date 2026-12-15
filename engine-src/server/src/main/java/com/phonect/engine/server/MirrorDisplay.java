package com.phonect.engine.server;

import android.content.Context;
import android.content.ContextWrapper;
import android.graphics.Rect;
import android.hardware.display.DisplayManager;
import android.hardware.display.VirtualDisplay;
import android.view.Surface;

import java.lang.reflect.Method;

/**
 * Feeds the encoder's input surface with a mirror of the main display.
 *
 * <p>Two strategies, tried in order, because neither is available on every
 * Android release when running as the shell user:</p>
 *
 * <ol>
 *   <li>The compositor's own display-creation entry point, reached by
 *   reflection. It is a hidden platform API whose exact shape has changed
 *   across releases (transaction object versus static transaction calls,
 *   projection with or without an orientation argument, and on newer
 *   releases the entry point may be gone entirely), so every call is
 *   discovered reflectively and any failure is logged before moving on.</li>
 *   <li>{@link DisplayManager#createVirtualDisplay} with the auto-mirror
 *   flag through the system context. This is a public API, but creating a
 *   mirroring virtual display is permission-gated on many builds, so it is
 *   the fallback rather than the first choice.</li>
 * </ol>
 *
 * <p>Either way the result is a handle whose {@link #release()} tears the
 * mirroring down. Nothing here assumes success: {@link #create} throws only
 * after both strategies have failed and been logged.</p>
 */
abstract class MirrorDisplay {
    abstract String strategy();

    abstract void release();

    static MirrorDisplay create(Context context, Surface surface,
                                int displayWidth, int displayHeight,
                                int encoderWidth, int encoderHeight,
                                int densityDpi) throws Exception {
        Exception firstFailure;
        try {
            return VirtualDisplayMirror.create(context, surface,
                    encoderWidth, encoderHeight, densityDpi);
        } catch (Throwable error) {
            firstFailure = error instanceof Exception
                    ? (Exception) error : new Exception(error);
            ServerLog.log("DisplayManager mirroring unavailable ("
                    + ServerLog.describe(error) + "), trying SurfaceControl");
        }
        try {
            return SurfaceControlMirror.create(surface, displayWidth, displayHeight,
                    encoderWidth, encoderHeight);
        } catch (Throwable error) {
            ServerLog.log("SurfaceControl mirroring unavailable ("
                    + ServerLog.describe(error) + ")");
            Exception combined = new Exception(
                    "no mirroring strategy worked; DisplayManager: "
                            + ServerLog.describe(firstFailure)
                            + "; SurfaceControl: " + ServerLog.describe(error));
            combined.initCause(error);
            throw combined;
        }
    }

    // ------------------------------------------------------------------
    // Strategy A: compositor display via reflection
    // ------------------------------------------------------------------

    private static final class SurfaceControlMirror extends MirrorDisplay {
        private final Class<?> surfaceControl;
        private final Object token;

        private SurfaceControlMirror(Class<?> surfaceControl, Object token) {
            this.surfaceControl = surfaceControl;
            this.token = token;
        }

        @Override
        String strategy() {
            return "SurfaceControl";
        }

        static SurfaceControlMirror create(Surface surface,
                                           int displayWidth, int displayHeight,
                                           int encoderWidth, int encoderHeight)
                throws Exception {
            Class<?> sc = Class.forName("android.view.SurfaceControl");
            Object token = createDisplayToken(sc);
            if (token == null) {
                throw new IllegalStateException("createDisplay returned no token");
            }
            Rect layerStackRect = new Rect(0, 0, displayWidth, displayHeight);
            Rect displayRect = new Rect(0, 0, encoderWidth, encoderHeight);
            try {
                configure(sc, token, surface, layerStackRect, displayRect);
            } catch (Throwable error) {
                destroyQuietly(sc, token);
                if (error instanceof Exception) {
                    throw (Exception) error;
                }
                throw new Exception(error);
            }
            return new SurfaceControlMirror(sc, token);
        }

        private static Object createDisplayToken(Class<?> sc) throws Exception {
            Method create = findMethod(sc, "createDisplay", String.class, boolean.class);
            if (create != null) {
                // A secure mirror can show protected content but needs more
                // privilege; try it first, then the plain variant.
                try {
                    return create.invoke(null, "phonect", Boolean.TRUE);
                } catch (Throwable secureFailure) {
                    ServerLog.log("secure SurfaceControl display refused ("
                            + ServerLog.describe(secureFailure) + "), retrying non-secure");
                    return create.invoke(null, "phonect", Boolean.FALSE);
                }
            }
            Method singleArg = findMethod(sc, "createDisplay", String.class);
            if (singleArg != null) {
                return singleArg.invoke(null, "phonect");
            }
            throw new NoSuchMethodException(
                    "SurfaceControl.createDisplay not present on this Android version");
        }

        private static void configure(Class<?> sc, Object token, Surface surface,
                                      Rect layerStackRect, Rect displayRect) throws Exception {
            // Preferred shape: a transaction object that is applied atomically.
            try {
                Class<?> transactionClass =
                        Class.forName("android.view.SurfaceControl$Transaction");
                Object transaction = transactionClass.getDeclaredConstructor().newInstance();
                try {
                    invoke(transaction, "setDisplaySurface", token, surface);
                    setProjection(transaction, token, layerStackRect, displayRect);
                    invoke(transaction, "setDisplayLayerStack", token, Integer.valueOf(0));
                    invoke(transaction, "apply");
                } finally {
                    closeQuietly(transaction);
                }
                return;
            } catch (Throwable transactionFailure) {
                ServerLog.log("SurfaceControl transaction shape failed ("
                        + ServerLog.describe(transactionFailure)
                        + "), trying static transaction calls");
            }
            // Older shape: static calls bracketed by open/close transaction.
            Method open = findMethod(sc, "openTransaction");
            Method close = findMethod(sc, "closeTransaction");
            if (open == null || close == null) {
                throw new NoSuchMethodException(
                        "neither SurfaceControl transaction shape is available");
            }
            open.invoke(null);
            try {
                invokeStatic(sc, "setDisplaySurface", token, surface);
                setProjectionStatic(sc, token, layerStackRect, displayRect);
                invokeStatic(sc, "setDisplayLayerStack", token, Integer.valueOf(0));
            } finally {
                close.invoke(null);
            }
        }

        private static void setProjection(Object transaction, Object token,
                                          Rect layerStackRect, Rect displayRect)
                throws Exception {
            // Orientation argument present on most releases; absent on old ones.
            Method withOrientation = findMethod(transaction.getClass(),
                    "setDisplayProjection",
                    android.os.IBinder.class, int.class, Rect.class, Rect.class);
            if (withOrientation != null) {
                withOrientation.invoke(transaction, token, Integer.valueOf(0),
                        layerStackRect, displayRect);
                return;
            }
            invoke(transaction, "setDisplayProjection", token, layerStackRect, displayRect);
        }

        private static void setProjectionStatic(Class<?> sc, Object token,
                                                Rect layerStackRect, Rect displayRect)
                throws Exception {
            Method withOrientation = findMethod(sc, "setDisplayProjection",
                    android.os.IBinder.class, int.class, Rect.class, Rect.class);
            if (withOrientation != null) {
                withOrientation.invoke(null, token, Integer.valueOf(0),
                        layerStackRect, displayRect);
                return;
            }
            invokeStatic(sc, "setDisplayProjection", token, layerStackRect, displayRect);
        }

        @Override
        void release() {
            // Detach the surface first so the compositor stops writing into
            // an encoder that is about to be released, then destroy.
            try {
                Class<?> transactionClass =
                        Class.forName("android.view.SurfaceControl$Transaction");
                Object transaction = transactionClass.getDeclaredConstructor().newInstance();
                try {
                    invoke(transaction, "setDisplaySurface", token, null);
                    invoke(transaction, "apply");
                } finally {
                    closeQuietly(transaction);
                }
            } catch (Throwable ignored) {
                // Destroy below is the essential part.
            }
            destroyQuietly(surfaceControl, token);
        }

        private static void destroyQuietly(Class<?> sc, Object token) {
            try {
                Method destroy = findMethod(sc, "destroyDisplay", android.os.IBinder.class);
                if (destroy != null) {
                    destroy.invoke(null, token);
                }
            } catch (Throwable error) {
                ServerLog.log("destroyDisplay failed: " + ServerLog.describe(error));
            }
        }

        private static void closeQuietly(Object transaction) {
            try {
                Method close = findMethod(transaction.getClass(), "close");
                if (close != null) {
                    close.invoke(transaction);
                }
            } catch (Throwable ignored) {
                // Nothing useful to do about a failed close.
            }
        }
    }

    // ------------------------------------------------------------------
    // Strategy B: public virtual display API with auto-mirror
    // ------------------------------------------------------------------

    private static final class VirtualDisplayMirror extends MirrorDisplay {
        private final VirtualDisplay virtualDisplay;

        private VirtualDisplayMirror(VirtualDisplay virtualDisplay) {
            this.virtualDisplay = virtualDisplay;
        }

        @Override
        String strategy() {
            return "DisplayManager virtual display";
        }

        static VirtualDisplayMirror create(Context context, Surface surface,
                                           int width, int height, int densityDpi)
                throws Exception {
            int density = densityDpi > 0 ? Math.max(72, Math.min(640, densityDpi)) : 320;
            Throwable lastFailure = null;

            // 1) Hidden static helper meant for shell capture processes:
            //    DisplayManager.createVirtualDisplay(name,w,h,displayId,surface)
            //    It resolves the package name from our uid itself.
            try {
                Method m = findMethod(DisplayManager.class, "createVirtualDisplay",
                        String.class, int.class, int.class, int.class, Surface.class);
                if (m != null) {
                    Object vd = m.invoke(null, "phonect", width, height, 0, surface);
                    if (vd instanceof VirtualDisplay) {
                        ServerLog.log("mirror strategy: static DisplayManager.createVirtualDisplay");
                        return new VirtualDisplayMirror((VirtualDisplay) vd);
                    }
                    throw new IllegalStateException("static createVirtualDisplay returned " + vd);
                }
                ServerLog.log("static DisplayManager.createVirtualDisplay not present");
            } catch (Throwable error) {
                lastFailure = error;
                ServerLog.log("static createVirtualDisplay failed: " + ServerLog.describe(error));
            }

            if (context == null) {
                throw new IllegalStateException("no system context available");
            }
            // The system context reports package "android", but we run as
            // shell uid 2000; DisplayManagerService validates that the
            // package name belongs to the calling uid and throws
            // "packageName must match the calling uid". Present the shell
            // package instead, which is the package of uid 2000.
            Context shellContext = new ContextWrapper(context) {
                @Override public String getPackageName() { return "com.android.shell"; }
                @Override public String getOpPackageName() { return "com.android.shell"; }
            };

            // 2) DisplayManager bound to the shell-package context.
            DisplayManager manager = null;
            try {
                java.lang.reflect.Constructor<DisplayManager> ctor =
                        DisplayManager.class.getDeclaredConstructor(Context.class);
                ctor.setAccessible(true);
                manager = ctor.newInstance(shellContext);
            } catch (Throwable error) {
                lastFailure = error;
                ServerLog.log("DisplayManager(Context) failed: " + ServerLog.describe(error));
                Object service = shellContext.getSystemService(Context.DISPLAY_SERVICE);
                if (service instanceof DisplayManager) manager = (DisplayManager) service;
            }
            if (manager == null) throw new IllegalStateException("display service unavailable");

            // 3) VirtualDisplayConfig variant (hidden, used on newer Android).
            try {
                Class<?> cfgClass = Class.forName("android.hardware.display.VirtualDisplayConfig");
                Class<?> builderClass = Class.forName(
                        "android.hardware.display.VirtualDisplayConfig$Builder");
                Object builder = builderClass
                        .getDeclaredConstructor(String.class, int.class, int.class, int.class)
                        .newInstance("phonect", width, height, density);
                invoke(builder, "setSurface", surface);
                invoke(builder, "setFlags",
                        Integer.valueOf(DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR));
                Object config = builderClass.getDeclaredMethod("build").invoke(builder);
                Method m = findMethod(DisplayManager.class, "createVirtualDisplay",
                        Context.class, cfgClass);
                if (m != null) {
                    Object vd = m.invoke(manager, shellContext, config);
                    if (vd instanceof VirtualDisplay) {
                        ServerLog.log("mirror strategy: VirtualDisplayConfig + shell context");
                        return new VirtualDisplayMirror((VirtualDisplay) vd);
                    }
                    throw new IllegalStateException("config createVirtualDisplay returned " + vd);
                }
                ServerLog.log("createVirtualDisplay(Context,VirtualDisplayConfig) not present");
            } catch (Throwable error) {
                lastFailure = error;
                ServerLog.log("VirtualDisplayConfig strategy failed: "
                        + ServerLog.describe(error));
            }

            // 4) Public API through the shell-package manager.
            int autoMirror = DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR;
            int[] flagSets = new int[]{
                    autoMirror,
                    autoMirror | DisplayManager.VIRTUAL_DISPLAY_FLAG_SECURE,
                    autoMirror | DisplayManager.VIRTUAL_DISPLAY_FLAG_PUBLIC,
            };
            for (int flags : flagSets) {
                try {
                    VirtualDisplay display = manager.createVirtualDisplay(
                            "phonect", width, height, density, surface, flags);
                    if (display != null) {
                        ServerLog.log("mirror strategy: public createVirtualDisplay flags=" + flags);
                        return new VirtualDisplayMirror(display);
                    }
                    lastFailure = new IllegalStateException(
                            "createVirtualDisplay returned null for flags " + flags);
                } catch (Throwable error) {
                    lastFailure = error;
                    ServerLog.log("createVirtualDisplay flags=" + flags
                            + " failed: " + ServerLog.describe(error));
                }
            }
            if (lastFailure instanceof Exception) throw (Exception) lastFailure;
            throw new Exception(lastFailure);
        }

        @Override
        void release() {
            try {
                virtualDisplay.release();
            } catch (Throwable error) {
                ServerLog.log("virtual display release failed: "
                        + ServerLog.describe(error));
            }
        }
    }

    // ------------------------------------------------------------------
    // Reflection helpers
    // ------------------------------------------------------------------

    /** Finds a declared method by name and exact parameter types, or null. */
    private static Method findMethod(Class<?> owner, String name, Class<?>... params) {
        try {
            Method method = owner.getDeclaredMethod(name, params);
            method.setAccessible(true);
            return method;
        } catch (Throwable ignored) {
            return null;
        }
    }

    /**
     * Invokes an instance method found by name, matching parameters by
     * assignability so the display token (an IBinder at runtime) and boxed
     * integers resolve without hard-coding hidden signatures.
     */
    private static void invoke(Object target, String name, Object... args) throws Exception {
        Method method = findCompatible(target.getClass(), name, args);
        if (method == null) {
            throw new NoSuchMethodException(
                    target.getClass().getName() + "." + name + " not found");
        }
        method.invoke(target, args);
    }

    private static void invokeStatic(Class<?> owner, String name, Object... args)
            throws Exception {
        Method method = findCompatible(owner, name, args);
        if (method == null) {
            throw new NoSuchMethodException(owner.getName() + "." + name + " not found");
        }
        method.invoke(null, args);
    }

    private static Method findCompatible(Class<?> owner, String name, Object[] args) {
        Method[] methods = owner.getDeclaredMethods();
        for (Method method : methods) {
            if (!method.getName().equals(name)) {
                continue;
            }
            Class<?>[] params = method.getParameterTypes();
            if (params.length != args.length) {
                continue;
            }
            boolean matches = true;
            for (int i = 0; i < params.length; i++) {
                if (!isAssignable(params[i], args[i])) {
                    matches = false;
                    break;
                }
            }
            if (matches) {
                method.setAccessible(true);
                return method;
            }
        }
        return null;
    }

    private static boolean isAssignable(Class<?> param, Object arg) {
        if (arg == null) {
            return !param.isPrimitive();
        }
        if (param.isInstance(arg)) {
            return true;
        }
        if (param == int.class && arg instanceof Integer) {
            return true;
        }
        if (param == boolean.class && arg instanceof Boolean) {
            return true;
        }
        return param == long.class && arg instanceof Long;
    }
}
