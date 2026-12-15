package com.phonect.engine.server;

import android.os.Looper;
import android.os.Process;

import java.io.IOException;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;

/**
 * Entry point of the phonect device server.
 *
 * <p>The server is a plain Java program launched on the phone through
 * {@code app_process} as the shell user, for example:</p>
 *
 * <pre>
 * adb push phonect-server.jar /data/local/tmp/
 * adb shell CLASSPATH=/data/local/tmp/phonect-server.jar \
 *     app_process / com.phonect.engine.server.Main \
 *     port=27183 maxSize=1280 bitRate=8000000 fps=60
 * adb forward tcp:27183 tcp:27183
 * </pre>
 *
 * <p>It listens on loopback only; the host reaches it through the adb
 * forward, so the mirroring port is never exposed to the local network.
 * One host is served at a time. When that host disconnects, the server
 * waits for the next connection instead of exiting, which makes host
 * restarts and USB replugs cheap. The process ends when the shell that
 * launched it is killed.</p>
 */
public final class Main {
    private Main() {
    }

    public static void main(String[] args) {
        Options options = Options.parse(args);
        prepareLooper();
        raisePriority();
        ServerLog.stdout("phonect server starting (" + options + ")");

        final ServerSocket serverSocket;
        try {
            serverSocket = new ServerSocket(options.port, 4,
                    InetAddress.getByName("127.0.0.1"));
            serverSocket.setReuseAddress(true);
        } catch (IOException e) {
            ServerLog.stdout("cannot listen on 127.0.0.1:" + options.port
                    + ": " + ServerLog.describe(e));
            System.exit(1);
            return;
        }

        Runtime.getRuntime().addShutdownHook(new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    serverSocket.close();
                } catch (IOException ignored) {
                    // Process is going away anyway.
                }
            }
        }, "phonect-shutdown"));

        ServerLog.stdout("listening on 127.0.0.1:" + options.port);
        while (!serverSocket.isClosed()) {
            Socket client;
            try {
                client = serverSocket.accept();
            } catch (IOException e) {
                if (serverSocket.isClosed()) {
                    break;
                }
                ServerLog.stdout("accept failed: " + ServerLog.describe(e));
                sleepQuietly(250L);
                continue;
            }
            try {
                new ClientSession(client, options).run();
            } catch (Throwable error) {
                // A session must never kill the listener: log and accept the
                // next host.
                ServerLog.stdout("session ended abnormally: "
                        + ServerLog.describe(error));
                try {
                    client.close();
                } catch (IOException ignored) {
                    // Already closed.
                }
            }
        }
        ServerLog.stdout("phonect server stopped");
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
