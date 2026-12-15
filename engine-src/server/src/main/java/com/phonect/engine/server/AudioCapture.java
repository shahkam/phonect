package com.phonect.engine.server;

import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaRecorder;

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
        int channelMask = AudioFormat.CHANNEL_IN_STEREO;
        int encoding = AudioFormat.ENCODING_PCM_16BIT;
        int minBuffer = AudioRecord.getMinBufferSize(SAMPLE_RATE, channelMask, encoding);
        int chunkBytes = SAMPLE_RATE * CHANNELS * 2 * FRAME_MS / 1000;
        int bufferBytes = Math.max(minBuffer, chunkBytes * 4);
        AudioRecord created = null;
        try {
            created = new AudioRecord(MediaRecorder.AudioSource.REMOTE_SUBMIX,
                    SAMPLE_RATE, channelMask, encoding, bufferBytes);
            if (created.getState() != AudioRecord.STATE_INITIALIZED) {
                throw new IllegalStateException("AudioRecord REMOTE_SUBMIX not initialized");
            }
            record = created;
            created.startRecording();
            if (created.getRecordingState() != AudioRecord.RECORDSTATE_RECORDING) {
                throw new IllegalStateException("AudioRecord did not enter recording state");
            }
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

    private static boolean isSilent(byte[] pcm, int length) {
        for (int i = 0; i + 1 < length; i += 2) {
            int sample = (pcm[i] & 0xff) | (pcm[i + 1] << 8);
            if (sample > 32 || sample < -32) return false;
        }
        return true;
    }
}
