package com.phonect.engine.server;

import android.net.LocalServerSocket;
import android.net.LocalSocket;
import android.net.LocalSocketAddress;
import android.os.Looper;
import android.os.Process;

import java.io.IOException;

/**
 * Entry point of the phonect device server.
 *
 * <p>The server is a plain Java program launched on the phone through
 * {@code app_process} as the shell user, for example:</p>
 *
 * <pre>
 * adb push phonect-server.jar /data/local/tmp/
 * adb reverse localabstract:phonect_0123abcd tcp:27183
 * adb shell CLASSPATH=/data/local/tmp/phonect-server.jar \
 *     app_process / com.phonect.engine.server.Main \
 *     socket=phonect_0123abcd tunnelForward=false \
 *     maxSize=1280 bitRate=8000000 fps=60
 * </pre>
 *
 * <p>The host connection rides an abstract local socket whose name
 * is unique per session — never a fixed TCP port. That matters for
 * two failure modes that used to loop forever: a leftover server
 * holding the fixed port, and {@code adb forward} accepting the
 * host connection before this process was listening, then closing
 * it. In the normal ({@code adb reverse}) setup the host listens
 * first and this server connects out to it, so neither can happen.
 * With {@code tunnelForward=true} ({@code adb forward} fallback,
 * e.g. some Wi-Fi adb setups) this server listens on the abstract
 * socket and accepts; the host retries its handshake until a real
 * protocol frame arrives.</p>
 *
 * <p>One process serves exactly one host session and then exits.
 * A reconnect is a fresh process with a fresh socket name, which
 * keeps stale encoder/display state out of new sessions.</p>
 */
public final class Main {
    /** Reverse-mode connect retry budget while the tunnel settles. */
    private static final long CONNECT_TIMEOUT_MS = 10000L;
    private static final long CONNECT_RETRY_MS = 100L;

    private Main() {
    }

    public static void main(String[] args) {
        Options options = Options.parse(args);
        prepareLooper();
        raisePriority();
        ServerLog.stdout("phonect server starting (" + options + ")");

        LocalSocket socket;
        try {
            socket = options.tunnelForward
                    ? acceptHost(options)
                    : connectToHost(options);
        } catch (IOException e) {
            ServerLog.stdout("cannot reach host via localabstract:"
                    + options.socketName + ": " + ServerLog.describe(e));
            System.exit(1);
            return;
        }

        try {
            new ClientSession(socket, options).run();
        } catch (Throwable error) {
            ServerLog.stdout("session ended abnormally: "
                    + ServerLog.describe(error));
        } finally {
            try {
                socket.close();
            } catch (IOException ignored) {
                // Already closed.
            }
        }
        ServerLog.stdout("phonect server stopped");
        // Encoder/display threads are daemons, but exit explicitly
        // so no vendor codec thread can keep a zombie server (and
        // its abstract socket name) alive after the session.
        System.exit(0);
    }

    /** adb forward fallback: listen on the abstract socket, accept once. */
    private static LocalSocket acceptHost(Options options) throws IOException {
        LocalServerSocket serverSocket = new LocalServerSocket(options.socketName);
        try {
            ServerLog.stdout("listening on localabstract:" + options.socketName);
            LocalSocket socket = serverSocket.accept();
            ServerLog.stdout("host connected via localabstract:" + options.socketName);
            return socket;
        } finally {
            // One session only: stop accepting immediately so no
            // second connection can queue behind this one.
            try {
                serverSocket.close();
            } catch (IOException ignored) {
                // Process serves one session, then exits anyway.
            }
        }
    }

    /**
     * adb reverse (normal path): the host is already listening on
     * its side of the tunnel before this process is spawned, so
     * connecting out succeeds as soon as we ask. The short retry
     * loop only covers tunnel setup jitter on slow devices.
     */
    private static LocalSocket connectToHost(Options options) throws IOException {
        long deadline = System.currentTimeMillis() + CONNECT_TIMEOUT_MS;
        IOException lastError = null;
        while (true) {
            LocalSocket socket = new LocalSocket();
            try {
                socket.connect(new LocalSocketAddress(options.socketName));
                ServerLog.stdout("connected to host via localabstract:"
                        + options.socketName);
                return socket;
            } catch (IOException e) {
                lastError = e;
                try {
                    socket.close();
                } catch (IOException ignored) {
                    // Never connected.
                }
                if (System.currentTimeMillis() >= deadline) {
                    throw lastError;
                }
                sleepQuietly(CONNECT_RETRY_MS);
            }
        }
    }

    /**
     * Several platform services expect a main looper to exist in the
     * process. Preparing one here (without looping on it; our work happens
     * on dedicated threads) avoids service lookups failing for that reason.
     */
    private static void prepareLooper() {
        try {
            if (Looper.myLooper() == null) {
                Looper.prepareMainLooper();
            }
        } catch (Throwable error) {
            ServerLog.stdout("main looper preparation failed: "
                    + ServerLog.describe(error));
        }
    }

    private static void raisePriority() {
        try {
            // Display-ish priority: encoding and input should not queue
            // behind background work on a busy phone.
            Process.setThreadPriority(Process.THREAD_PRIORITY_DISPLAY);
        } catch (Throwable ignored) {
            // Priority is an optimisation, not a requirement.
        }
    }

    private static void sleepQuietly(long millis) {
        try {
            Thread.sleep(millis);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }
}
