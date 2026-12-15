package com.phonect.engine.server;

import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.content.Context;
import android.content.ContextWrapper;

import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Captures phone playback audio as low-latency PCM.
 *
 * <p>Running as shell, the only route that can hear other apps is
 * REMOTE_SUBMIX. Some OEM builds deny it or return silence; that is
 * reported honestly and video continues without audio. We deliberately
 * do not fall back to the microphone: forwarding room audio while
 * claiming it is phone audio would be wrong and a privacy problem.</p>
 *
 * Payload: sampleRate(u32 BE), channels(u8), bits(u8), reserved(u16),
 * then interleaved little-endian PCM16. 48 kHz stereo is ~1.54 Mbit/s,
 * acceptable on USB/Wi-Fi and avoids codec availability differences.
 */
final class AudioCapture {
    interface Listener {
        void onAudio(byte[] payload, long ptsMicros);
    }

    private static final int SAMPLE_RATE = 48000;
    private static final int CHANNELS = 2;
    private static final int FRAME_MS = 20;

    private final Listener listener;
    private final AtomicBoolean running = new AtomicBoolean(false);
    private Thread thread;
    private volatile AudioRecord record;

    AudioCapture(Listener listener) {
        this.listener = listener;
    }

    synchronized void start() {
        if (running.get()) return;
        running.set(true);
        thread = new Thread(new Runnable() {
            @Override public void run() { captureLoop(); }
        }, "phonect-audio");
        thread.setDaemon(true);
        thread.start();
    }

    synchronized void stop() {
        running.set(false);
        AudioRecord current = record;
        record = null;
        if (current != null) {
            try { current.stop(); } catch (Throwable ignored) { }
            try { current.release(); } catch (Throwable ignored) { }
        }
        if (thread != null) thread.interrupt();
        thread = null;
    }

    private void captureLoop() {
        int chunkBytes = SAMPLE_RATE * CHANNELS * 2 * FRAME_MS / 1000;
        AudioRecord created = null;
        try {
            // openRecord() only returns a record that has actually
            // entered RECORDSTATE_RECORDING (see below).
            created = openRecord();
            record = created;
            ServerLog.log("audio capture started: REMOTE_SUBMIX 48000Hz stereo PCM16");
            byte[] pcm = new byte[chunkBytes];
            boolean loggedSilence = false;
            long silentChunks = 0;
            while (running.get()) {
                int read = created.read(pcm, 0, pcm.length, AudioRecord.READ_BLOCKING);
                if (read < 0) throw new IllegalStateException("AudioRecord read error " + read);
                if (read == 0) continue;
                if (isSilent(pcm, read)) {
                    silentChunks++;
                    if (!loggedSilence && silentChunks > 250) {
                        loggedSilence = true;
                        ServerLog.log("audio capture is silent so far; this phone/OEM may block playback capture or nothing is playing");
                    }
                } else {
                    silentChunks = 0;
                }
                byte[] payload = new byte[8 + read];
                payload[0] = (byte) (SAMPLE_RATE >>> 24);
                payload[1] = (byte) (SAMPLE_RATE >>> 16);
                payload[2] = (byte) (SAMPLE_RATE >>> 8);
                payload[3] = (byte) SAMPLE_RATE;
                payload[4] = (byte) CHANNELS;
                payload[5] = 16;
                System.arraycopy(pcm, 0, payload, 8, read);
                listener.onAudio(payload, System.nanoTime() / 1000L);
            }
        } catch (Throwable error) {
            if (running.get()) {
                ServerLog.log("audio unavailable: " + ServerLog.describe(error)
                        + " (video continues; phone/OEM may block REMOTE_SUBMIX playback capture)");
            }
        } finally {
            running.set(false);
            if (created != null) {
                try { created.stop(); } catch (Throwable ignored) { }
                try { created.release(); } catch (Throwable ignored) { }
            }
            if (record == created) record = null;
        }
    }

    /**
     * Open REMOTE_SUBMIX, trying attribution/format variants.
     *
     * <p>IllegalState/not-initialized here is usually attribution:
     * a bare AudioRecord in app_process attributes to package
     * "android" while running as shell uid 2000, and audio policy
     * rejects CAPTURE_AUDIO_OUTPUT for that mismatch (same root
     * cause as the clipboard "Package android does not belong to
     * 2000"). Builder.setContext with a com.android.shell wrapper
     * fixes the attribution. Fallbacks: plain constructor, then
     * 44.1 kHz mono (some OEM mixers reject 48 kHz stereo submix).
     * Every attempt is logged; no microphone substitution.</p>
     */
    private AudioRecord openRecord() {
        String[] labels = {
            "REMOTE_SUBMIX 48k stereo, shell package context",
            "REMOTE_SUBMIX 48k stereo, plain",
            "REMOTE_SUBMIX 48k stereo, shell wrapper + not privacy-sensitive",
        };
        Throwable last = null;
        for (int attempt = 0; attempt < labels.length; attempt++) {
            int rate = SAMPLE_RATE;
            int channels = CHANNELS;
            int mask = channels == 1
                    ? AudioFormat.CHANNEL_IN_MONO : AudioFormat.CHANNEL_IN_STEREO;
            int minBuffer = AudioRecord.getMinBufferSize(
                    rate, mask, AudioFormat.ENCODING_PCM_16BIT);
            if (minBuffer <= 0) {
                ServerLog.log("[audio-diag] " + labels[attempt]
                        + ": getMinBufferSize=" + minBuffer);
                continue;
            }
            int bufferBytes = Math.max(minBuffer, rate * channels * 2 * FRAME_MS / 1000 * 4);
            AudioRecord candidate = null;
            try {
                if (attempt == 1) {
                    candidate = new AudioRecord(MediaRecorder.AudioSource.REMOTE_SUBMIX,
                            rate, mask, AudioFormat.ENCODING_PCM_16BIT, bufferBytes);
                } else {
                    AudioRecord.Builder builder = new AudioRecord.Builder()
                            .setAudioSource(MediaRecorder.AudioSource.REMOTE_SUBMIX)
                            .setAudioFormat(new AudioFormat.Builder()
                                    .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                                    .setSampleRate(rate)
                                    .setChannelMask(mask)
                                    .build())
                            .setBufferSizeInBytes(bufferBytes);
                    Context shell = attempt == 2
                            ? shellWrapperContext() : shellPackageContext();
                    if (shell != null) builder.setContext(shell);
                    if (attempt == 2) {
                        // setPrivacySensitive(false): API 30+, via
                        // reflection so older devices just skip it.
                        try {
                            builder.getClass()
                                    .getMethod("setPrivacySensitive", boolean.class)
                                    .invoke(builder, Boolean.FALSE);
                        } catch (Throwable ignored) {
                        }
                    }
                    candidate = builder.build();
                }
                if (candidate.getState() != AudioRecord.STATE_INITIALIZED) {
                    throw new IllegalStateException("state=" + candidate.getState());
                }
                ServerLog.log("[audio-diag] opened " + labels[attempt]);
                // Opening is not enough: on the Xiaomi/HyperOS build in
                // the 1.4.5 log the first variant opened fine but
                // startRecording() never entered RECORDSTATE_RECORDING,
                // and the old code gave up without trying the other
                // variants. Start here, inside the attempt loop, so a
                // refused start falls through to the next variant.
                candidate.startRecording();
                if (candidate.getRecordingState()
                        != AudioRecord.RECORDSTATE_RECORDING) {
                    throw new IllegalStateException(
                            "did not enter recording state (recordingState="
                            + candidate.getRecordingState() + ")");
                }
                ServerLog.log("[audio-diag] recording started: " + labels[attempt]);
                return candidate;
            } catch (Throwable error) {
                last = error;
                ServerLog.log("[audio-diag] " + labels[attempt] + " failed: "
                        + ServerLog.describe(error));
                if (candidate != null) {
                    try { candidate.release(); } catch (Throwable ignored) { }
                }
            }
        }
        throw new IllegalStateException("REMOTE_SUBMIX unavailable on this phone"
                + (last == null ? "" : ": " + ServerLog.describe(last))
                + " (CAPTURE_AUDIO_OUTPUT likely denied for shell on this OEM build)");
    }

    /** Real com.android.shell package context (correct attribution). */
    private static Context shellPackageContext() {
        Context base = DisplayProbe.systemContext();
        if (base == null) return null;
        try {
            return base.createPackageContext("com.android.shell",
                    Context.CONTEXT_IGNORE_SECURITY);
        } catch (Throwable error) {
            ServerLog.log("[audio-diag] createPackageContext(com.android.shell) failed: "
                    + ServerLog.describe(error) + "; using wrapper");
            return shellWrapperContext();
        }
    }

    private static Context shellWrapperContext() {
        Context base = DisplayProbe.systemContext();
        if (base == null) return null;
        return new ContextWrapper(base) {
            @Override public String getPackageName() { return "com.android.shell"; }
            @Override public String getOpPackageName() { return "com.android.shell"; }
        };
    }

    private static boolean isSilent(byte[] pcm, int length) {
        for (int i = 0; i + 1 < length; i += 2) {
            int sample = (pcm[i] & 0xff) | (pcm[i + 1] << 8);
            if (sample > 32 || sample < -32) return false;
        }
        return true;
    }
}
