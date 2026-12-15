'use strict';

/* Separate emulator window: device frame + WebCodecs video + input.
   Video frames arrive only here — the main window shows status only. */
const api = window.phonect;
const params = new URLSearchParams(location.search);
const phone = document.getElementById('emuPhone');
const canvas = document.getElementById('emuCanvas');
const statusEl = document.getElementById('emuStatus');
const ctx = canvas.getContext('2d');

function applyFrame(frame, finish) {
  if (frame) phone.dataset.frame = frame;
  if (finish) phone.dataset.finish = finish;
}
applyFrame(params.get('frame') || 'aurora', params.get('finish') || 'graphite');
if (api.onEmulatorFrame) api.onEmulatorFrame(({ frame, finish }) => applyFrame(frame, finish));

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
canvas.addEventListener('keydown', (e) => {
  if (KEYS[e.key]) { e.preventDefault();
    api.ownControl({ kind: 'key', keycode: KEYS[e.key], action: 0 });
    api.ownControl({ kind: 'key', keycode: KEYS[e.key], action: 1 });
  } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey) {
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
