package com.phonect.engine.server;

import java.io.EOFException;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.Charset;

/**
 * Wire framing shared by both directions.
 *
 * <pre>
 * offset  size  field
 * 0       4     magic 'P' 'N' 'C' 'T'
 * 4       1     protocol version (1)
 * 5       1     message type
 * 6       2     flags, big-endian
 * 8       8     presentation timestamp in microseconds, big-endian (0 if n/a)
 * 16      4     payload length, big-endian
 * 20      n     payload
 * </pre>
 *
 * Server to host: HELLO(0), VIDEO(1), LOG(2), PONG(3), AUDIO(4), CLIPBOARD(5).
 * Host to server: TOUCH(16), KEY(17), TEXT(18), SCROLL(19), PING(20), SET_CLIPBOARD(21).
 * VIDEO flags: bit0 keyframe, bit1 codec configuration (SPS/PPS).
 */
final class Protocol {
    static final int VERSION = 1;
    static final int HEADER_SIZE = 20;
    /** Generous ceiling; a larger announced payload means a desynced stream. */
    static final int MAX_PAYLOAD = 4 * 1024 * 1024;
    static final Charset UTF_8 = Charset.forName("UTF-8");

    static final int TYPE_HELLO = 0;
    static final int TYPE_VIDEO = 1;
    static final int TYPE_LOG = 2;
    static final int TYPE_PONG = 3;
    static final int TYPE_AUDIO = 4;
    static final int TYPE_CLIPBOARD = 5;

    static final int TYPE_TOUCH = 16;
    static final int TYPE_KEY = 17;
    static final int TYPE_TEXT = 18;
    static final int TYPE_SCROLL = 19;
    static final int TYPE_PING = 20;
    static final int TYPE_SET_CLIPBOARD = 21;

    static final int FLAG_KEYFRAME = 1;
    static final int FLAG_CODEC_CONFIG = 2;

    private Protocol() {
    }

    static final class Packet {
        final int type;
        final int flags;
        final long ptsMicros;
        final byte[] payload;

        Packet(int type, int flags, long ptsMicros, byte[] payload) {
            this.type = type;
            this.flags = flags;
            this.ptsMicros = ptsMicros;
            this.payload = payload == null ? new byte[0] : payload;
        }

        boolean isVideo() {
            return type == TYPE_VIDEO;
        }

        boolean isDroppableMedia() {
            return type == TYPE_AUDIO || (isVideo() && !isKeyframeOrConfig());
        }

        boolean isKeyframeOrConfig() {
            return isVideo() && (flags & (FLAG_KEYFRAME | FLAG_CODEC_CONFIG)) != 0;
        }
    }

    static Packet hello(int width, int height, int fps) {
        String json = "{\"width\":" + width
                + ",\"height\":" + height
                + ",\"codec\":\"h264\""
                + ",\"fps\":" + fps + "}";
        return new Packet(TYPE_HELLO, 0, 0, json.getBytes(UTF_8));
    }

    static Packet log(String text) {
        return new Packet(TYPE_LOG, 0, 0, text.getBytes(UTF_8));
    }

    static Packet pong(long ptsMicros) {
        // Echo the ping timestamp so the host can measure RTT and
        // tell our PONG apart from any other frame.
        return new Packet(TYPE_PONG, 0, ptsMicros, new byte[0]);
    }

    /** Writes one framed packet. Callers serialise access to the stream. */
    static void write(OutputStream out, Packet packet) throws IOException {
        byte[] header = new byte[HEADER_SIZE];
        header[0] = 'P';
        header[1] = 'N';
        header[2] = 'C';
        header[3] = 'T';
        header[4] = (byte) VERSION;
        header[5] = (byte) packet.type;
        header[6] = (byte) (packet.flags >>> 8);
        header[7] = (byte) packet.flags;
        long pts = packet.ptsMicros;
        for (int i = 15; i >= 8; i--) {
            header[i] = (byte) pts;
            pts >>>= 8;
        }
        int length = packet.payload.length;
        header[16] = (byte) (length >>> 24);
        header[17] = (byte) (length >>> 16);
        header[18] = (byte) (length >>> 8);
        header[19] = (byte) length;
        out.write(header);
        if (length > 0) {
            out.write(packet.payload);
        }
    }

    /**
     * Reads one framed packet, blocking until a full packet arrives.
     *
     * @throws EOFException when the peer closed the connection cleanly
     * @throws IOException  on a bad magic, unknown version, or absurd length;
     *                      the stream cannot be resynchronised after any of
     *                      those, so the session is dropped
     */
    static Packet read(InputStream in) throws IOException {
        byte[] header = new byte[HEADER_SIZE];
        readFully(in, header, 0, HEADER_SIZE);
        if (header[0] != 'P' || header[1] != 'N' || header[2] != 'C' || header[3] != 'T') {
            throw new IOException("bad packet magic, stream desynchronised");
        }
        int version = header[4] & 0xff;
        if (version != VERSION) {
            throw new IOException("unsupported protocol version " + version);
        }
        int type = header[5] & 0xff;
        int flags = ((header[6] & 0xff) << 8) | (header[7] & 0xff);
        long pts = 0;
        for (int i = 8; i < 16; i++) {
            pts = (pts << 8) | (header[i] & 0xffL);
        }
        int length = ((header[16] & 0xff) << 24)
                | ((header[17] & 0xff) << 16)
                | ((header[18] & 0xff) << 8)
                | (header[19] & 0xff);
        if (length < 0 || length > MAX_PAYLOAD) {
            throw new IOException("implausible payload length " + length);
        }
        byte[] payload = new byte[length];
        if (length > 0) {
            readFully(in, payload, 0, length);
        }
        return new Packet(type, flags, pts, payload);
    }

    private static void readFully(InputStream in, byte[] buffer, int offset, int count)
            throws IOException {
        int done = 0;
        while (done < count) {
            int read = in.read(buffer, offset + done, count - done);
            if (read < 0) {
                throw new EOFException("peer closed connection");
            }
            done += read;
        }
    }

    // ---- payload field helpers (big-endian, matching the header) ----

    static int intAt(byte[] payload, int offset) {
        return ((payload[offset] & 0xff) << 24)
                | ((payload[offset + 1] & 0xff) << 16)
                | ((payload[offset + 2] & 0xff) << 8)
                | (payload[offset + 3] & 0xff);
    }

    static float floatAt(byte[] payload, int offset) {
        return Float.intBitsToFloat(intAt(payload, offset));
    }
}
