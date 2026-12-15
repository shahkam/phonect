package com.phonect.engine.server;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.EOFException;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.concurrent.atomic.AtomicBoolean;

import android.net.LocalSocket;

/**
 * One connected host. Owns the socket writer thread, the capture pipeline,
 * the input injector and a supervisor thread that watches for display
 * rotation/resize and pipeline failure.
 *
 * <p>Threading model: the control thread (the caller of {@link #run()})
 * reads host messages and injects input; the encoder drain thread produces
 * video; both only enqueue packets. A single writer thread owns the socket
 * output stream, which keeps framing intact without locks around writes.
 * The supervisor is the only thread that starts or stops pipelines after
 * the initial one, so rotation handling cannot race encoder teardown.</p>
 *
 * <p>When the host disconnects the session cleans up and returns;
 * the process then exits. A reconnect is a fresh process with a
 * fresh abstract socket name, never a second session here.</p>
 */
final class ClientSession implements EncoderPipeline.Listener, ServerLog.Sink,
        OutboundQueue.DropListener {
    private static final long SUPERVISOR_TICK_MS = 1000L;
    private static final long RESTART_MIN_INTERVAL_MS = 1000L;
    private static final long PIPELINE_RETRY_MS = 2000L;
    private static final long DROP_LOG_INTERVAL_MS = 5000L;

    private final LocalSocket socket;
    private final Options options;
    private final DisplayProbe displayProbe = new DisplayProbe();
    private final InputInjector injector = new InputInjector();
    private final OutboundQueue outbound = new OutboundQueue(this);
    private final AtomicBoolean running = new AtomicBoolean(false);
    private final Object pipelineLock = new Object();

    private volatile EncoderPipeline pipeline;
    private volatile DisplayProbe.Result currentDisplay;
    private volatile String pendingRestartReason;
    private volatile long lastPipelineAttemptMs;
    private volatile long lastDropLogMs;
    private volatile int pipelineAttempts;
    private Thread writerThread;
    private Thread supervisorThread;
    private AudioCapture audioCapture;
    private ClipboardSync clipboardSync;

    ClientSession(LocalSocket socket, Options options) {
        this.socket = socket;
        this.options = options;
    }

    void run() {
        running.set(true);
        ServerLog.setSink(this);
        try {
            try {
                socket.setSendBufferSize(256 * 1024);
            } catch (IOException ignored) {
                // Buffer size is a hint; the default is acceptable.
            }
            // First frame the host sees: proof the real server (not
            // just an adb tunnel accept) is on the other end.
            ServerLog.log("host connected via localabstract:" + options.socketName);

            writerThread = startDaemon("phonect-writer", new Runnable() {
                @Override
                public void run() {
                    writerLoop();
                }
            });

            // Initial pipeline. Failure here is not fatal to the session:
            // the supervisor keeps retrying while control messages (ping,
            // input) continue to work, and the host sees the reason as LOG.
            DisplayProbe.Result display = displayProbe.probe();
            currentDisplay = display;
            injector.setDisplaySize(display.width, display.height);
            ServerLog.log("display " + display);
            synchronized (pipelineLock) {
                startPipelineLocked(display);
            }

            if (options.audio) {
                audioCapture = new AudioCapture(new AudioCapture.Listener() {
                    @Override public void onAudio(byte[] payload, long ptsMicros) {
                        if (running.get()) {
                            outbound.offer(new Protocol.Packet(
                                    Protocol.TYPE_AUDIO, 0, ptsMicros, payload));
                        }
                    }
                });
                audioCapture.start();
            } else {
                ServerLog.log("audio disabled by host option");
            }
            // Always created: Unicode text input pastes through the
            // clipboard even when clipboard *sync* is off. The option
            // only controls publishing phone clipboard changes.
            clipboardSync = new ClipboardSync(new ClipboardSync.Listener() {
                @Override public void onClipboard(String text) {
                    if (running.get()) {
                        outbound.offer(new Protocol.Packet(Protocol.TYPE_CLIPBOARD,
                                0, 0, text.getBytes(Protocol.UTF_8)));
                    }
                }
            });
            injector.setClipboard(clipboardSync);
            if (options.clipboard) {
                clipboardSync.start();
            }

            supervisorThread = startDaemon("phonect-supervisor", new Runnable() {
                @Override
                public void run() {
                    supervisorLoop();
                }
            });

            controlLoop();
        } catch (EOFException e) {
            ServerLog.log("host disconnected");
        } catch (IOException e) {
            if (running.get()) {
                ServerLog.log("session I/O error: " + ServerLog.describe(e));
            }
        } catch (Throwable error) {
            // Never close silently: the host must see WHY (capture /
            // encoder / reflection failure), not just a dropped
            // socket. Give the writer a moment to flush the LOG
            // frame before shutdown closes the socket.
            ServerLog.log("session failed: " + ServerLog.describe(error));
            try {
                Thread.sleep(300L);
            } catch (InterruptedException interrupted) {
                Thread.currentThread().interrupt();
            }
        } finally {
            shutdown();
        }
    }

    // ------------------------------------------------------------------
    // Control channel
    // ------------------------------------------------------------------

    private void controlLoop() throws IOException {
        InputStream in = new BufferedInputStream(socket.getInputStream(), 64 * 1024);
        while (running.get()) {
            Protocol.Packet packet = Protocol.read(in);
            dispatch(packet);
        }
    }

    private void dispatch(Protocol.Packet packet) {
        byte[] payload = packet.payload;
        switch (packet.type) {
            case Protocol.TYPE_TOUCH:
                if (payload.length >= 14) {
                    injector.touch(payload[0] & 0xff, payload[1] & 0xff,
                            Protocol.floatAt(payload, 2),
                            Protocol.floatAt(payload, 6),
                            Protocol.floatAt(payload, 10));
                } else {
                    ServerLog.log("short TOUCH payload: " + payload.length + " bytes");
                }
                break;
            case Protocol.TYPE_KEY:
                if (payload.length >= 5) {
                    injector.key(Protocol.intAt(payload, 0), payload[4] == 0);
                } else {
                    ServerLog.log("short KEY payload: " + payload.length + " bytes");
                }
                break;
            case Protocol.TYPE_TEXT:
                injector.text(new String(payload, Protocol.UTF_8));
                break;
            case Protocol.TYPE_SCROLL:
                if (payload.length >= 16) {
                    injector.scroll(Protocol.floatAt(payload, 0),
                            Protocol.floatAt(payload, 4),
                            Protocol.floatAt(payload, 8),
                            Protocol.floatAt(payload, 12));
                } else {
                    ServerLog.log("short SCROLL payload: " + payload.length + " bytes");
                }
                break;
            case Protocol.TYPE_PING:
                outbound.offer(Protocol.pong(packet.ptsMicros));
                break;
            case Protocol.TYPE_SET_CLIPBOARD:
                if (clipboardSync != null) {
                    clipboardSync.setFromHost(new String(payload, Protocol.UTF_8));
                }
                break;
            default:
                ServerLog.log("ignoring unknown host message type " + packet.type);
                break;
        }
    }

    // ------------------------------------------------------------------
    // Writer
    // ------------------------------------------------------------------

    private void writerLoop() {
        try {
            OutputStream out = new BufferedOutputStream(
                    socket.getOutputStream(), 64 * 1024);
            while (running.get()) {
                Protocol.Packet packet = outbound.take();
                if (packet == null) {
                    break;
                }
                Protocol.write(out, packet);
                // Flush per packet: a frame sitting in a buffer is latency
                // the user can feel, and packets are already frame-sized.
                out.flush();
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        } catch (IOException e) {
            if (running.get()) {
                ServerLog.log("socket write failed: " + ServerLog.describe(e));
            }
        } finally {
            // Closing the socket unblocks the control thread's read, which
            // drives the rest of session teardown.
            closeSocketQuietly();
        }
    }

    // ------------------------------------------------------------------
    // Pipeline lifecycle and supervision
    // ------------------------------------------------------------------

    /**
     * Starts a pipeline for the given display size and queues HELLO before
     * any video can be produced. Caller must hold {@link #pipelineLock}.
     *
     * @return true when the pipeline is up
     */
    private boolean startPipelineLocked(DisplayProbe.Result display) {
        lastPipelineAttemptMs = System.currentTimeMillis();
        try {
            EncoderPipeline created = EncoderPipeline.create(options,
                    DisplayProbe.systemContext(), display, this);
            pipeline = created;
            currentDisplay = display;
            injector.setDisplaySize(display.width, display.height);
            outbound.clearVideo();
            outbound.offer(Protocol.hello(created.encoderWidth,
                    created.encoderHeight, options.fps));
            created.startDrain();
            return true;
        } catch (Throwable error) {
            pipeline = null;
            pipelineAttempts++;
            ServerLog.log("pipeline start failed (attempt " + pipelineAttempts
                    + "): " + ServerLog.describe(error) + " (will retry)");
            return false;
        }
    }

    private void restartPipeline(String reason, DisplayProbe.Result display) {
        synchronized (pipelineLock) {
            if (!running.get()) {
                return;
            }
            ServerLog.log("restarting pipeline: " + reason);
            injector.cancelTouch();
            EncoderPipeline old = pipeline;
            pipeline = null;
            if (old != null) {
                old.stop();
            }
            outbound.clearVideo();
            if (!startPipelineLocked(display)) {
                // Supervisor retry logic takes it from here; the display
                // size is recorded so a later success uses fresh geometry.
                currentDisplay = display;
            }
        }
    }

    private void supervisorLoop() {
        while (running.get()) {
            try {
                Thread.sleep(SUPERVISOR_TICK_MS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return;
            }
            if (!running.get()) {
                return;
            }
            try {
                superviseOnce();
            } catch (Throwable error) {
                ServerLog.log("supervisor tick failed: " + ServerLog.describe(error));
            }
        }
    }

    private void superviseOnce() {
        DisplayProbe.Result display = displayProbe.probe();
        DisplayProbe.Result known = currentDisplay;
        long now = System.currentTimeMillis();

        if (known != null && !display.sameSize(known)) {
            // Rotation or a resolution change: encoder geometry and input
            // scaling both depend on the size, so rebuild and re-HELLO.
            ServerLog.log("display size changed " + known.width + "x" + known.height
                    + " -> " + display.width + "x" + display.height);
            pendingRestartReason = null;
            restartPipeline("display size changed", display);
            return;
        }

        String reason = pendingRestartReason;
        if (reason != null && now - lastPipelineAttemptMs >= RESTART_MIN_INTERVAL_MS) {
            pendingRestartReason = null;
            restartPipeline(reason, display);
            return;
        }

        if (pipeline == null && now - lastPipelineAttemptMs >= PIPELINE_RETRY_MS) {
            synchronized (pipelineLock) {
                if (running.get() && pipeline == null) {
                    startPipelineLocked(display);
                }
            }
        }
    }

    // ------------------------------------------------------------------
    // Callbacks
    // ------------------------------------------------------------------

    @Override
    public void onVideo(byte[] payload, int flags, long ptsMicros) {
        if (!running.get()) {
            return;
        }
        outbound.offer(new Protocol.Packet(Protocol.TYPE_VIDEO, flags, ptsMicros, payload));
    }

    @Override
    public void onError(String reason, Throwable error) {
        // Do not restart from the drain thread itself: teardown joins that
        // thread. The supervisor picks the request up within a second.
        ServerLog.log(reason + ": " + ServerLog.describe(error));
        pendingRestartReason = reason;
    }

    @Override
    public void onLog(String message) {
        if (running.get()) {
            outbound.offer(Protocol.log(message));
        }
    }

    @Override
    public void onVideoDropped(long totalDropped) {
        EncoderPipeline current = pipeline;
        if (current != null) {
            current.requestSyncFrame();
        }
        long now = System.currentTimeMillis();
        if (now - lastDropLogMs >= DROP_LOG_INTERVAL_MS) {
            lastDropLogMs = now;
            // Stdout only: a LOG packet would compete with the very video
            // the link is struggling to carry.
            ServerLog.stdout("outbound queue full; dropped " + totalDropped
                    + " video packet(s) so far, sync frame requested");
        }
    }

    // ------------------------------------------------------------------
    // Teardown
    // ------------------------------------------------------------------

    private void shutdown() {
        running.set(false);
        if (audioCapture != null) audioCapture.stop();
        if (clipboardSync != null) clipboardSync.stop();
        ServerLog.clearSink(this);
        injector.cancelTouch();
        injector.close();
        synchronized (pipelineLock) {
            EncoderPipeline current = pipeline;
            pipeline = null;
            if (current != null) {
                current.stop();
            }
        }
        outbound.close();
        closeSocketQuietly();
        joinQuietly(writerThread);
        joinQuietly(supervisorThread);
        ServerLog.stdout("session closed");
    }

    private void closeSocketQuietly() {
        try {
            socket.close();
        } catch (IOException ignored) {
            // Already closed.
        }
    }

    private static Thread startDaemon(String name, Runnable runnable) {
        Thread thread = new Thread(runnable, name);
        thread.setDaemon(true);
        thread.start();
        return thread;
    }

    private static void joinQuietly(Thread thread) {
        if (thread != null && thread != Thread.currentThread()) {
            try {
                thread.join(1500L);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        }
    }
}
