package com.phonect.engine.server;

/**
 * Tiny logger. Everything goes to stdout (visible in the adb shell that
 * launched the server, which is where a human debugging a phone looks
 * first). A connected client session may additionally install a sink so the
 * same lines reach the host as LOG packets.
 */
final class ServerLog {
    interface Sink {
        void onLog(String message);
    }

    private static volatile Sink sink;

    private ServerLog() {
    }

    static void setSink(Sink newSink) {
        sink = newSink;
    }

    static void clearSink(Sink expected) {
        if (sink == expected) {
            sink = null;
        }
    }

    static void stdout(String message) {
        System.out.println("[phonect-server] " + message);
        System.out.flush();
    }

    /** Log to stdout and, if a client is attached, to the host as well. */
    static void log(String message) {
        stdout(message);
        Sink current = sink;
        if (current != null) {
            try {
                current.onLog(message);
            } catch (Throwable ignored) {
                // Logging must never take the server down with it.
            }
        }
    }

    static void log(String message, Throwable error) {
        String detail = error == null ? "" : ": " + describe(error);
        log(message + detail);
    }

    /** One-line description of a failure, unwrapping reflection wrappers. */
    static String describe(Throwable error) {
        Throwable current = error;
        while (current != null
                && current.getCause() != null
                && (current instanceof java.lang.reflect.InvocationTargetException
                    || current instanceof RuntimeException && current.getMessage() == null)) {
            current = current.getCause();
        }
        if (current == null) {
            return "unknown error";
        }
        String message = current.getMessage();
        return current.getClass().getSimpleName()
                + (message == null || message.length() == 0 ? "" : ": " + message);
    }
}
