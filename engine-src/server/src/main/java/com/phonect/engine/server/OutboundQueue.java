package com.phonect.engine.server;

import java.util.ArrayDeque;
import java.util.Iterator;

/**
 * Bounded queue between packet producers (encoder drain thread, control
 * thread, logger) and the single socket writer thread.
 *
 * <p>Backpressure policy, aimed at a host or USB link that cannot keep up:
 * the encoder must never block on the socket, so producers only enqueue.
 * When the queue is full, ordinary video frames are dropped and the drop
 * listener is asked to request a fresh sync frame from the encoder (the
 * decoder cannot use later frames until one arrives anyway). Keyframes,
 * codec configuration and control packets (HELLO/PONG/LOG) instead evict
 * the oldest queued video to make room, because losing them breaks the
 * stream or the session, while stale video is worthless once newer frames
 * exist.</p>
 */
final class OutboundQueue {
    interface DropListener {
        void onVideoDropped(long totalDropped);
    }

    private static final int MAX_PACKETS = 120;
    private static final long MAX_BYTES = 8L * 1024L * 1024L;

    private final ArrayDeque<Protocol.Packet> queue = new ArrayDeque<Protocol.Packet>();
    private final DropListener dropListener;
    private long queuedBytes;
    private long droppedVideo;
    private boolean closed;

    OutboundQueue(DropListener dropListener) {
        this.dropListener = dropListener;
    }

    /** Enqueues a packet, applying the drop/evict policy above. */
    void offer(Protocol.Packet packet) {
        boolean notifyDrop = false;
        long droppedSnapshot = 0;
        synchronized (this) {
            if (closed) {
                return;
            }
            int size = packet.payload.length;
            boolean fits = queue.size() < MAX_PACKETS
                    && queuedBytes + size <= MAX_BYTES;
            if (!fits) {
                if (packet.isDroppableMedia()) {
                    droppedVideo++;
                    notifyDrop = true;
                    droppedSnapshot = droppedVideo;
                } else {
                    // Make room by discarding the oldest video first,
                    // preferring frames the decoder can live without.
                    while ((queue.size() >= MAX_PACKETS
                            || queuedBytes + size > MAX_BYTES)
                            && evictOldestVideo(packet.isKeyframeOrConfig())) {
                        droppedVideo++;
                        notifyDrop = true;
                        droppedSnapshot = droppedVideo;
                    }
                    if (queue.size() < MAX_PACKETS
                            && queuedBytes + size <= MAX_BYTES) {
                        enqueueLocked(packet);
                    } else if (packet.isDroppableMedia()) {
                        droppedVideo++;
                        notifyDrop = true;
                        droppedSnapshot = droppedVideo;
                    }
                    // A control packet that still does not fit is dropped
                    // silently; the queue is full of control packets only
                    // when the peer has stopped reading entirely.
                }
            } else {
                enqueueLocked(packet);
            }
        }
        // Notify outside the lock: the listener talks to the encoder, and
        // holding the queue lock across that could stall the writer.
        if (notifyDrop && dropListener != null) {
            dropListener.onVideoDropped(droppedSnapshot);
        }
    }

    private void enqueueLocked(Protocol.Packet packet) {
        queue.addLast(packet);
        queuedBytes += packet.payload.length;
        notifyAll();
    }

    /**
     * Removes the oldest video packet. Non-keyframes go first; keyframes
     * and configuration are only evicted when {@code evictAnyVideo} is set
     * (a newer keyframe supersedes a queued older one).
     */
    private boolean evictOldestVideo(boolean evictAnyVideo) {
        Iterator<Protocol.Packet> it = queue.iterator();
        Protocol.Packet oldestKeyframe = null;
        while (it.hasNext()) {
            Protocol.Packet candidate = it.next();
            if (!candidate.isVideo() && candidate.type != Protocol.TYPE_AUDIO) {
                continue;
            }
            if (candidate.isDroppableMedia()) {
                it.remove();
                queuedBytes -= candidate.payload.length;
                return true;
            }
            if (oldestKeyframe == null) {
                oldestKeyframe = candidate;
            }
        }
        if (evictAnyVideo && oldestKeyframe != null) {
            queue.remove(oldestKeyframe);
            queuedBytes -= oldestKeyframe.payload.length;
            return true;
        }
        return false;
    }

    /** Drops every queued video packet (used before a pipeline restart). */
    synchronized void clearVideo() {
        Iterator<Protocol.Packet> it = queue.iterator();
        while (it.hasNext()) {
            Protocol.Packet packet = it.next();
            if (packet.isVideo()) {
                it.remove();
                queuedBytes -= packet.payload.length;
            }
        }
    }

    /** Takes the next packet, blocking; returns null once closed and empty. */
    synchronized Protocol.Packet take() throws InterruptedException {
        while (queue.isEmpty()) {
            if (closed) {
                return null;
            }
            wait();
        }
        Protocol.Packet packet = queue.removeFirst();
        queuedBytes -= packet.payload.length;
        return packet;
    }

    synchronized void close() {
        closed = true;
        queue.clear();
        queuedBytes = 0;
        notifyAll();
    }

    synchronized long droppedVideoCount() {
        return droppedVideo;
    }
}
