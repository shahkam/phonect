package com.phonect.engine.server;

import android.content.Context;
import android.media.MediaCodec;
import android.media.MediaCodecInfo;
import android.media.MediaFormat;
import android.os.Bundle;
import android.view.Surface;

import java.nio.ByteBuffer;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * One capture-and-encode pipeline: a mirroring display feeding the input
 * surface of an AVC {@link MediaCodec} encoder, plus the thread that drains
 * encoded access units and hands them to the session.
 *
 * <p>Configuration notes, from the Android MediaCodec documentation and
 * general platform behaviour:</p>
 * <ul>
 *   <li>Surface input ({@code COLOR_FormatSurface}) so frames move from the
 *   compositor to the encoder without touching application memory.</li>
 *   <li>Constant bitrate where the encoder accepts it; a two-second
 *   keyframe interval bounds recovery time after packet loss.</li>
 *   <li>{@code repeat-previous-frame-after} asks the encoder to re-emit the
 *   last frame after 100&nbsp;ms of stillness, so a static screen still
 *   produces a trickle of frames and the host can tell "still" from
 *   "stuck". Some encoders ignore the key; the host must not depend on it.</li>
 *   <li>Low-latency hints are best-effort. Configuration is attempted with
 *   the full hint set first and retried with progressively plainer formats,
 *   because vendor encoders differ in which keys they tolerate.</li>
 *   <li>SPS/PPS are captured from the codec-specific data and from config
 *   buffers, sent as their own packet, and also prepended to every
 *   keyframe that does not already carry them, so a decoder can start (or
 *   restart after drops) at any keyframe.</li>
 * </ul>
 */
final class EncoderPipeline {
    interface Listener {
        void onVideo(byte[] payload, int flags, long ptsMicros);

        void onError(String reason, Throwable error);
    }

    private static final String MIME_AVC = "video/avc";
    private static final int BITRATE_MODE_CBR = 2;
    private static final long REPEAT_FRAME_AFTER_MICROS = 100000L; // 100 ms
    private static final long SYNC_REQUEST_THROTTLE_MS = 500L;

    final int displayWidth;
    final int displayHeight;
    final int encoderWidth;
    final int encoderHeight;
    final String strategy;

    private final Listener listener;
    private final MediaCodec codec;
    private final Surface inputSurface;
    private final MirrorDisplay mirror;
    private final AtomicBoolean running = new AtomicBoolean(false);
    private volatile byte[] codecConfig;
    private volatile long lastSyncRequestMs;
    private Thread drainThread;

    private EncoderPipeline(Listener listener, MediaCodec codec, Surface inputSurface,
                            MirrorDisplay mirror, int displayWidth, int displayHeight,
                            int encoderWidth, int encoderHeight) {
        this.listener = listener;
        this.codec = codec;
        this.inputSurface = inputSurface;
        this.mirror = mirror;
        this.displayWidth = displayWidth;
        this.displayHeight = displayHeight;
        this.encoderWidth = encoderWidth;
        this.encoderHeight = encoderHeight;
        this.strategy = mirror.strategy();
    }

    /**
     * Builds and starts the encoder and its mirroring display. The drain
     * thread is not started yet; call {@link #startDrain()} once the session
     * has queued the HELLO packet, so configuration and frames can never
     * overtake it on the wire.
     */
    static EncoderPipeline create(Options options, Context context,
                                  DisplayProbe.Result display, Listener listener)
            throws Exception {
        int[] size = options.encoderSize(display.width, display.height);
        int encoderWidth = size[0];
        int encoderHeight = size[1];

        MediaCodec codec = null;
        Surface surface = null;
        Exception lastFailure = null;
        // Richest configuration first; plainer retries for picky encoders.
        for (int level = 2; level >= 0 && codec == null; level--) {
            MediaCodec candidate = null;
            try {
                candidate = MediaCodec.createEncoderByType(MIME_AVC);
                candidate.configure(buildFormat(options, encoderWidth, encoderHeight, level),
                        null, null, MediaCodec.CONFIGURE_FLAG_ENCODE);
                surface = candidate.createInputSurface();
                codec = candidate;
            } catch (Throwable error) {
                lastFailure = error instanceof Exception
                        ? (Exception) error : new Exception(error);
                ServerLog.log("encoder configure level " + level + " failed ("
                        + ServerLog.describe(error) + ")"
                        + (level > 0 ? ", retrying plainer" : ""));
                if (surface != null) {
                    surface.release();
                    surface = null;
                }
                if (candidate != null) {
                    try {
                        candidate.release();
                    } catch (Throwable ignored) {
                        // Already failing; nothing more to salvage.
                    }
                }
            }
        }
        if (codec == null || surface == null) {
            throw lastFailure != null ? lastFailure
                    : new IllegalStateException("encoder creation failed");
        }

        MirrorDisplay mirror;
        try {
            mirror = MirrorDisplay.create(context, surface,
                    display.width, display.height,
                    encoderWidth, encoderHeight, display.densityDpi);
        } catch (Exception error) {
            surface.release();
            try {
                codec.release();
            } catch (Throwable ignored) {
                // Preserve the mirroring failure as the reported cause.
            }
            throw error;
        }

        try {
            codec.start();
        } catch (Throwable error) {
            mirror.release();
            surface.release();
            try {
                codec.release();
            } catch (Throwable ignored) {
                // Preserve the start failure as the reported cause.
            }
            throw error instanceof Exception ? (Exception) error : new Exception(error);
        }

        ServerLog.log("pipeline up: display " + display.width + "x" + display.height
                + " -> encoded " + encoderWidth + "x" + encoderHeight
                + " via " + mirror.strategy());
        return new EncoderPipeline(listener, codec, surface, mirror,
                display.width, display.height, encoderWidth, encoderHeight);
    }

    private static MediaFormat buildFormat(Options options, int width, int height, int level) {
        MediaFormat format = MediaFormat.createVideoFormat(MIME_AVC, width, height);
        format.setInteger(MediaFormat.KEY_COLOR_FORMAT,
                MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface);
        format.setInteger(MediaFormat.KEY_BIT_RATE, options.bitRate);
        format.setInteger(MediaFormat.KEY_FRAME_RATE, options.fps);
        format.setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 2);
        if (level >= 1) {
            // String keys are used for newer format entries so this code also
            // runs on releases whose SDK constants predate them; an encoder
            // that dislikes a key fails configure and we retry plainer.
            setQuietly(format, "bitrate-mode", BITRATE_MODE_CBR);
            setQuietly(format, "max-bframes", 0);
            try {
                format.setLong("repeat-previous-frame-after", REPEAT_FRAME_AFTER_MICROS);
            } catch (Throwable ignored) {
                // Optional key; absence only affects static-screen frames.
            }
        }
        if (level >= 2) {
            setQuietly(format, "low-latency", 1);
            setQuietly(format, "priority", 0); // realtime priority
            setQuietly(format, "operating-rate", options.fps);
            setQuietly(format, "latency", 0);
        }
        return format;
    }

    private static void setQuietly(MediaFormat format, String key, int value) {
        try {
            format.setInteger(key, value);
        } catch (Throwable ignored) {
            // Best-effort hint only.
        }
    }

    void startDrain() {
        if (!running.compareAndSet(false, true)) {
            return;
        }
        drainThread = new Thread(new Runnable() {
            @Override
            public void run() {
                drainLoop();
            }
        }, "phonect-encoder-drain");
        drainThread.setDaemon(true);
        drainThread.start();
    }

    boolean isRunning() {
        return running.get();
    }

    /**
     * Asks the encoder for a sync frame soon, throttled so a burst of drops
     * does not turn into a keyframe storm. Used after queue drops: frames
     * after a drop are undecodable until the next keyframe regardless.
     */
    void requestSyncFrame() {
        long now = System.currentTimeMillis();
        if (now - lastSyncRequestMs < SYNC_REQUEST_THROTTLE_MS) {
            return;
        }
        lastSyncRequestMs = now;
        try {
            Bundle params = new Bundle();
            params.putInt(MediaCodec.PARAMETER_KEY_REQUEST_SYNC_FRAME, 0);
            codec.setParameters(params);
        } catch (Throwable error) {
            ServerLog.stdout("sync frame request failed: " + ServerLog.describe(error));
        }
    }

    private void drainLoop() {
        MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
        try {
            while (running.get()) {
                int index = codec.dequeueOutputBuffer(info, 10000L);
                if (index == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                    captureConfigFromFormat(codec.getOutputFormat());
                    continue;
                }
                if (index < 0) {
                    // Try-again-later and the deprecated buffers-changed
                    // signal both land here; neither needs action.
                    continue;
                }
                try {
                    handleOutputBuffer(index, info);
                } finally {
                    try {
                        codec.releaseOutputBuffer(index, false);
                    } catch (Throwable ignored) {
                        // Codec is being torn down; the loop check will exit.
                    }
                }
                if ((info.flags & MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) {
                    break;
                }
            }
        } catch (Throwable error) {
            if (running.get()) {
                listener.onError("encoder drain failed", error);
            }
        }
    }

    private void handleOutputBuffer(int index, MediaCodec.BufferInfo info) {
        if (info.size <= 0) {
            return;
        }
        ByteBuffer buffer = codec.getOutputBuffer(index);
        if (buffer == null) {
            return;
        }
        byte[] payload = new byte[info.size];
        buffer.position(info.offset);
        buffer.limit(info.offset + info.size);
        buffer.get(payload);

        boolean isConfig = (info.flags & MediaCodec.BUFFER_FLAG_CODEC_CONFIG) != 0;
        boolean isKeyframe = (info.flags & MediaCodec.BUFFER_FLAG_KEY_FRAME) != 0;

        if (isConfig) {
            byte[] config = ensureAnnexB(payload);
            codecConfig = config;
            listener.onVideo(config, Protocol.FLAG_CODEC_CONFIG, info.presentationTimeUs);
            return;
        }

        int flags = 0;
        if (isKeyframe) {
            flags |= Protocol.FLAG_KEYFRAME;
            byte[] config = codecConfig;
            if (config != null && !containsNalType(payload, 7)) {
                payload = concat(config, payload);
            }
        }
        listener.onVideo(payload, flags, info.presentationTimeUs);
    }

    private void captureConfigFromFormat(MediaFormat format) {
        try {
            byte[] sps = bufferBytes(format.getByteBuffer("csd-0"));
            byte[] pps = bufferBytes(format.getByteBuffer("csd-1"));
            if (sps == null && pps == null) {
                return;
            }
            byte[] config = concat(
                    sps == null ? new byte[0] : ensureAnnexB(sps),
                    pps == null ? new byte[0] : ensureAnnexB(pps));
            codecConfig = config;
            listener.onVideo(config, Protocol.FLAG_CODEC_CONFIG, 0L);
        } catch (Throwable error) {
            ServerLog.stdout("reading codec-specific data failed: "
                    + ServerLog.describe(error));
        }
    }

    private static byte[] bufferBytes(ByteBuffer buffer) {
        if (buffer == null) {
            return null;
        }
        ByteBuffer copy = buffer.duplicate();
        byte[] bytes = new byte[copy.remaining()];
        copy.get(bytes);
        return bytes.length == 0 ? null : bytes;
    }

    /** Prefixes an Annex-B start code unless the data already begins with one. */
    private static byte[] ensureAnnexB(byte[] data) {
        if (data.length >= 4 && data[0] == 0 && data[1] == 0
                && (data[2] == 1 || (data[2] == 0 && data[3] == 1))) {
            return data;
        }
        byte[] result = new byte[data.length + 4];
        result[2] = 0;
        result[3] = 1;
        System.arraycopy(data, 0, result, 4, data.length);
        return result;
    }

    /** Scans Annex-B start codes for a NAL unit of the given type. */
    private static boolean containsNalType(byte[] data, int nalType) {
        for (int i = 0; i + 3 < data.length; i++) {
            if (data[i] == 0 && data[i + 1] == 0) {
                int headerIndex = -1;
                if (data[i + 2] == 1) {
                    headerIndex = i + 3;
                } else if (i + 4 < data.length && data[i + 2] == 0 && data[i + 3] == 1) {
                    headerIndex = i + 4;
                }
                if (headerIndex >= 0 && headerIndex < data.length
                        && (data[headerIndex] & 0x1f) == nalType) {
                    return true;
                }
            }
        }
        return false;
    }

    private static byte[] concat(byte[] first, byte[] second) {
        byte[] result = new byte[first.length + second.length];
        System.arraycopy(first, 0, result, 0, first.length);
        System.arraycopy(second, 0, result, first.length, second.length);
        return result;
    }

    /**
     * Stops capture and encoding. The mirror is released first so the
     * compositor stops producing frames, then the drain thread is given a
     * moment to leave the codec before it is released underneath it.
     */
    void stop() {
        boolean wasRunning = running.getAndSet(false);
        try {
            mirror.release();
        } catch (Throwable ignored) {
            // Teardown continues regardless.
        }
        Thread thread = drainThread;
        if (wasRunning && thread != null && thread != Thread.currentThread()) {
            try {
                thread.join(1000L);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        }
        try {
            codec.stop();
        } catch (Throwable ignored) {
            // A codec in an error state may refuse to stop; release anyway.
        }
        try {
            codec.release();
        } catch (Throwable ignored) {
            // Nothing further can be done with a broken codec.
        }
        try {
            inputSurface.release();
        } catch (Throwable ignored) {
            // Same reasoning as above.
        }
    }
}
