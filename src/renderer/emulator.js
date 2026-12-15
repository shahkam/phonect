'use strict';

/* Separate emulator window: device frame + WebCodecs video + input.
   Video frames arrive only here — the main window shows status only. */
const api = window.phonect;
const params = new URLSearchParams(location.search);
const phone = document.getElementById('emuPhone');
const canvas = document.getElementById('emuCanvas');
const statusEl = document.getElementById('emuStatus');
const ctx = canvas.getContext('2d');

const FRAMES = ['aurora', 'slab', 'island', 'fold', 'tablet', 'frameless'];
const FINISHES = ['graphite', 'sage', 'sand', 'sky', 'blush'];
function applyFrame(frame, finish) {
  if (FRAMES.includes(frame)) phone.dataset.frame = frame;
  if (FINISHES.includes(finish)) phone.dataset.finish = finish;
}
applyFrame(params.get('frame') || 'aurora', params.get('finish') || 'graphite');
if (api.onEmulatorFrame) api.onEmulatorFrame(({ frame, finish }) => applyFrame(frame, finish));
if (params.get('demo')) { // screenshot/demo wallpaper so frame features are visible over "video"
  canvas.width = 576; canvas.height = 1280;
  const g = ctx.createLinearGradient(0, 0, 576, 1280);
  g.addColorStop(0, '#1d4a3a'); g.addColorStop(.55, '#123524'); g.addColorStop(1, '#0a1f16');
  ctx.fillStyle = g; ctx.fillRect(0, 0, 576, 1280);
  ctx.fillStyle = 'rgba(200,241,105,.85)'; ctx.beginPath(); ctx.arc(288, 430, 120, 0, 7); ctx.fill();
  ctx.fillStyle = '#eef3ec'; ctx.font = '700 92px system-ui'; ctx.textAlign = 'center';
  ctx.fillText('09:41', 288, 760); ctx.font = '500 34px system-ui'; ctx.fillText('Phonect demo', 288, 820);
  setStatus('');
}

function setStatus(text) {
  statusEl.textContent = text || '';
  statusEl.classList.toggle('hidden', !text);
}

/* ---------- input ---------- */
const pos = (e) => {
  const r = canvas.getBoundingClientRect();
  return { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)),
           y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) };
};
let down = false;
canvas.addEventListener('pointerdown', (e) => { down = true; canvas.setPointerCapture(e.pointerId); canvas.focus();
  api.ownControl({ kind: 'touch', action: 0, pointerId: 0, ...pos(e), pressure: 1 }); });
canvas.addEventListener('pointermove', (e) => { if (down)
  api.ownControl({ kind: 'touch', action: 2, pointerId: 0, ...pos(e), pressure: 1 }); });
const up = (e) => { if (!down) return; down = false;
  api.ownControl({ kind: 'touch', action: 1, pointerId: 0, ...pos(e), pressure: 0 }); };
canvas.addEventListener('pointerup', up);
canvas.addEventListener('pointercancel', up);
canvas.addEventListener('wheel', (e) => { e.preventDefault();
  api.ownControl({ kind: 'scroll', ...pos(e), dx: -e.deltaX / 100, dy: -e.deltaY / 100 }); }, { passive: false });
const KEYS = { Backspace: 67, Enter: 66, Escape: 4, Tab: 61, ArrowUp: 19, ArrowDown: 20,
  ArrowLeft: 21, ArrowRight: 22, Delete: 112, Home: 122, End: 123 };
let lastComposed = { text: '', at: 0 };
canvas.addEventListener('compositionend', (e) => {
  // IME-composed text (some Persian/Arabic layouts compose instead of
  // emitting plain keydown characters). Dedupe against keydown below.
  if (e.data) {
    lastComposed = { text: e.data, at: Date.now() };
    api.ownControl({ kind: 'text', text: e.data });
  }
});
canvas.addEventListener('keydown', (e) => {
  if (e.isComposing || e.keyCode === 229) return; // compositionend sends it
  if (KEYS[e.key]) { e.preventDefault();
    api.ownControl({ kind: 'key', keycode: KEYS[e.key], action: 0 });
    api.ownControl({ kind: 'key', keycode: KEYS[e.key], action: 1 });
  } else if ([...e.key].length === 1 && !e.ctrlKey && !e.metaKey) {
    if (e.key === lastComposed.text && Date.now() - lastComposed.at < 50) return;
    e.preventDefault();
    // One code point: Persian/Arabic letters and emoji (surrogate
    // pairs, e.key.length === 2) included. The engine pastes
    // characters that have no key mapping.
    api.ownControl({ kind: 'text', text: e.key });
  }
});

/* ---------- WebCodecs decode ---------- */
const own = { decoder: null, configured: false, width: 0, height: 0 };
function hello(event) {
  own.width = event.width; own.height = event.height;
  canvas.width = event.width; canvas.height = event.height;
  own.configured = false;
  setStatus('');
  canvas.focus();
}
function frame(event) {
  if (!('VideoDecoder' in window)) { setStatus('WebCodecs not available in this build'); return; }
  if (!own.decoder || own.decoder.state === 'closed') {
    own.decoder = new VideoDecoder({
      output: (f) => { ctx.drawImage(f, 0, 0, canvas.width, canvas.height); f.close(); },
      error: (err) => setStatus(`Decoder error: ${err.message}`)
    });
    own.configured = false;
  }
  if (!own.configured) {
    if (!event.keyframe || !event.description || !event.codec) return;
    own.decoder.configure({ codec: event.codec, codedWidth: own.width, codedHeight: own.height,
      description: event.description, optimizeForLatency: true });
    own.configured = true;
  }
  if (own.decoder.decodeQueueSize > 8 && !event.keyframe) return; // drop to stay live
  own.decoder.decode(new EncodedVideoChunk({
    type: event.keyframe ? 'key' : 'delta',
    timestamp: Number(event.ptsMicros) || performance.now() * 1000,
    data: event.data
  }));
}

if (api.onSessionEvent) {
  api.onSessionEvent((event) => {
    if (event.type === 'own-hello') hello(event);
    if (event.type === 'own-frame') frame(event);
    if (event.type === 'status') setStatus(event.message);
    if (event.type === 'error') setStatus(event.message);
  });
}

/* Demo only: paint a fake phone screen for screenshots. */
if (params.get('demo')) {
  canvas.width = 540; canvas.height = 1170;
  const g = ctx.createLinearGradient(0, 0, 540, 1170);
  g.addColorStop(0, '#1d4a3a'); g.addColorStop(.55, '#0e2a22'); g.addColorStop(1, '#243312');
  ctx.fillStyle = g; ctx.fillRect(0, 0, 540, 1170);
  ctx.fillStyle = '#eef3ec'; ctx.font = '800 92px system-ui'; ctx.textAlign = 'center';
  ctx.fillText(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false }), 270, 240);
  ctx.font = '600 34px system-ui'; ctx.fillStyle = '#57d9c5';
  ctx.fillText(new Date().toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' }), 270, 300);
  const colors = ['#c8f169', '#57d9c5', '#ffb86b', '#ff7a6b', '#8ec5ff', '#d3a6ff', '#f2f2f2', '#ffd166'];
  for (let i = 0; i < 16; i++) {
    const x = 52 + (i % 4) * 118; const y = 430 + Math.floor(i / 4) * 138;
    ctx.fillStyle = colors[i % colors.length];
    ctx.beginPath(); ctx.roundRect(x, y, 84, 84, 22); ctx.fill();
  }
  ctx.fillStyle = 'rgba(0,0,0,.45)';
  ctx.beginPath(); ctx.roundRect(36, 1030, 468, 104, 34); ctx.fill();
  for (let i = 0; i < 4; i++) {
    ctx.fillStyle = colors[(i + 2) % colors.length];
    ctx.beginPath(); ctx.roundRect(66 + i * 118, 1042, 80, 80, 22); ctx.fill();
  }
  setStatus('');
}
canvas.focus();

/* ---------- phone audio (PCM -> WebAudio) ---------- */
const audioState = { ctx: null, gain: null, dest: null, nextTime: 0, volume: 0.8, muted: false };
function ensureAudio() {
  if (audioState.ctx) return audioState.ctx;
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;
  audioState.ctx = new AC({ sampleRate: 48000, latencyHint: 'interactive' });
  audioState.gain = audioState.ctx.createGain();
  audioState.gain.gain.value = audioState.muted ? 0 : audioState.volume;
  audioState.dest = audioState.ctx.createMediaStreamDestination();
  audioState.gain.connect(audioState.ctx.destination);
  audioState.gain.connect(audioState.dest);
  audioState.nextTime = 0;
  return audioState.ctx;
}
function playAudio(event) {
  const ctx = ensureAudio();
  if (!ctx) return;
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  const pcm = new Int16Array(event.data);
  const frames = Math.floor(pcm.length / event.channels);
  if (!frames) return;
  const buffer = ctx.createBuffer(event.channels, frames, event.sampleRate);
  for (let ch = 0; ch < event.channels; ch++) {
    const out = buffer.getChannelData(ch);
    for (let i = 0; i < frames; i++) out[i] = pcm[i * event.channels + ch] / 32768;
  }
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  source.connect(audioState.gain);
  const now = ctx.currentTime + 0.03;
  if (audioState.nextTime < now || audioState.nextTime > now + 0.5) audioState.nextTime = now;
  source.start(audioState.nextTime);
  audioState.nextTime += buffer.duration;
}
if (api.onSessionEvent) {
  api.onSessionEvent((event) => { if (event.type === 'own-audio') playAudio(event); });
}
if (api.onAudioControl) {
  api.onAudioControl(({ volume, muted }) => {
    audioState.volume = Math.max(0, Math.min(1, Number(volume ?? 80) / 100));
    audioState.muted = Boolean(muted);
    if (audioState.gain) audioState.gain.gain.value = audioState.muted ? 0 : audioState.volume;
  });
}
if (api.getSettings) {
  api.getSettings().then(({ settings }) => {
    audioState.volume = (settings.audioVolume ?? 80) / 100;
    audioState.muted = Boolean(settings.audioMuted);
  }).catch(() => {});
}

/* ---------- recording (canvas + audio -> MediaRecorder) ---------- */
const recordingState = { recorder: null };
function pickMime() {
  const candidates = ['video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/mp4',
    'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
  return candidates.find((m) => window.MediaRecorder && MediaRecorder.isTypeSupported(m)) || '';
}
async function startRecording() {
  if (recordingState.recorder) return;
  try {
    if (!window.MediaRecorder) throw new Error('MediaRecorder is not available in this build');
    ensureAudio();
    const stream = canvas.captureStream(60);
    if (audioState.dest) {
      for (const track of audioState.dest.stream.getAudioTracks()) stream.addTrack(track);
    }
    const mime = pickMime();
    const recorder = new MediaRecorder(stream, {
      ...(mime ? { mimeType: mime } : {}),
      videoBitsPerSecond: 12000000,
      audioBitsPerSecond: 128000
    });
    recordingState.recorder = recorder;
    recorder.ondataavailable = async (e) => {
      if (e.data && e.data.size) api.sendRecordChunk(await e.data.arrayBuffer());
    };
    recorder.onstop = () => { recordingState.recorder = null; setStatus(''); };
    recorder.onerror = (e) => api.recordError(e.error ? e.error.message : 'MediaRecorder error');
    recorder.start(1000);
    api.recordStarted({ mime: recorder.mimeType || mime });
    setStatus('● Recording');
  } catch (err) {
    api.recordError(err.message);
  }
}
function stopRecording() {
  const recorder = recordingState.recorder;
  if (recorder && recorder.state !== 'inactive') recorder.stop();
}
if (api.onRecordStart) api.onRecordStart(() => startRecording());
if (api.onRecordStop) api.onRecordStop(() => stopRecording());
