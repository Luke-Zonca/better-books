// Module worker that runs neural text-to-speech off the main thread.
//   Kokoro-82M via kokoro-js (Apache 2.0)
//   Piper voices via onnxruntime-web + the piper_phonemize (espeak-ng) WebAssembly build
// Messages in:  {type:'load', id, engine, key?}  {type:'synth', id, engine, voice|key, speaker, text, urgent}  {type:'clear'}
// Messages out: {type:'ready'|'progress'|'audio'|'error'|'cancelled', ...}

const KOKORO_URL = 'https://cdn.jsdelivr.net/npm/kokoro-js@1.2.1/+esm';
const KOKORO_MODEL = 'onnx-community/Kokoro-82M-v1.0-ONNX';
const ORT_URL = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.18.0/dist/esm/ort.wasm.min.js';
const ORT_WASM = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.18.0/dist/';
const PHONEMIZE_JS = 'https://cdn.jsdelivr.net/npm/@mintplex-labs/piper-tts-web@1.0.5/dist/piper-o91UDS6e.js';
const PHONEMIZE_BASE = 'https://cdn.jsdelivr.net/npm/@diffusionstudio/piper-wasm@1.0.0/build/piper_phonemize';
const PIPER_HF = 'https://huggingface.co/rhasspy/piper-voices/resolve/main/';
const CACHE = 'bb-voices-v1';

const post = (msg, transfer) => self.postMessage(msg, transfer || []);

// ---------- downloads with progress + Cache Storage ----------
async function fetchCached(url, label, engine) {
  let cache = null;
  try { cache = await caches.open(CACHE); } catch {}
  const hit = cache && await cache.match(url);
  if (hit) return hit.arrayBuffer();
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Download failed (${res.status}) for ${label}`);
  const total = +res.headers.get('content-length') || 0;
  let buf;
  if (res.body && total > 2e6) {
    const reader = res.body.getReader();
    const chunks = [];
    let loaded = 0, lastPost = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      loaded += value.length;
      const now = Date.now();
      if (now - lastPost > 150) { lastPost = now; post({ type: 'progress', engine, label, loaded, total }); }
    }
    post({ type: 'progress', engine, label, loaded: total, total });
    buf = await new Blob(chunks).arrayBuffer();
  } else buf = await res.arrayBuffer();
  if (cache) cache.put(url, new Response(buf.slice(0))).catch(() => {});
  return buf;
}

// ---------- WAV encoding ----------
function toWav(pcm, rate) {
  const buf = new ArrayBuffer(44 + pcm.length * 2);
  const v = new DataView(buf);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + pcm.length * 2, true); str(8, 'WAVE'); str(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, pcm.length * 2, true);
  for (let i = 0, o = 44; i < pcm.length; i++, o += 2) {
    const s = Math.max(-1, Math.min(1, pcm[i]));
    v.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Blob([buf], { type: 'audio/wav' });
}

// Trim long leading/trailing silence so sentences flow together naturally.
function trim(pcm, rate) {
  const th = 0.008, pad = Math.round(rate * 0.04);
  let a = 0, b = pcm.length - 1;
  while (a < b && Math.abs(pcm[a]) < th) a++;
  while (b > a && Math.abs(pcm[b]) < th) b--;
  return normalize(pcm.subarray(Math.max(0, a - pad), Math.min(pcm.length, b + pad)));
}

// Bring every sentence up to a consistent, comfortable loudness.
// (Piper voices in particular come out quiet, peaking around -9 dB.)
function normalize(pcm) {
  let peak = 0;
  for (let i = 0; i < pcm.length; i++) { const s = Math.abs(pcm[i]); if (s > peak) peak = s; }
  if (peak < 1e-4) return pcm;
  const gain = Math.min(0.92 / peak, 4);
  const out = new Float32Array(pcm.length);
  for (let i = 0; i < pcm.length; i++) out[i] = pcm[i] * gain;
  return out;
}

// ---------- Kokoro ----------
let kokoroP = null, kokoroDevice = 'wasm';
function loadKokoro() {
  if (kokoroP) return kokoroP;
  kokoroP = (async () => {
    const { KokoroTTS } = await import(KOKORO_URL);
    let last = 0;
    const progress_callback = p => {
      if (!p || p.status !== 'progress' || !(p.total > 1e6)) return;
      const now = Date.now();
      if (now - last < 150 && p.loaded < p.total) return;
      last = now;
      post({ type: 'progress', engine: 'kokoro', label: 'Kokoro voices', loaded: p.loaded, total: p.total });
    };
    // The 8-bit model is 92 MB and runs on any device. (The WebGPU build needs the
    // 326 MB full-precision model, which is too heavy a first download for a reader.)
    kokoroDevice = 'wasm';
    return KokoroTTS.from_pretrained(KOKORO_MODEL, { dtype: 'q8', device: 'wasm', progress_callback });
  })();
  kokoroP.then(() => post({ type: 'ready', engine: 'kokoro', device: kokoroDevice }), () => { kokoroP = null; });
  return kokoroP;
}
async function synthKokoro(text, voice) {
  const tts = await loadKokoro();
  const out = await tts.generate(text, { voice });
  return toWav(trim(out.audio, out.sampling_rate), out.sampling_rate);
}

// ---------- Piper ----------
let ortP = null, phonP = null;
const piperModels = new Map(); // key -> Promise<{cfg, session}>

function loadOrt() {
  return ortP ||= import(ORT_URL).then(m => {
    const ort = m.default && m.default.InferenceSession ? m.default : m;
    ort.env.wasm.wasmPaths = ORT_WASM;
    ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 2) : 1;
    return ort;
  }).catch(e => { ortP = null; throw e; });
}
function loadPhonemizer() {
  return phonP ||= (async () => {
    const [mod, wasm, data] = await Promise.all([
      import(PHONEMIZE_JS),
      fetchCached(PHONEMIZE_BASE + '.wasm', 'pronunciation engine', 'piper'),
      fetchCached(PHONEMIZE_BASE + '.data', 'pronunciation data', 'piper'),
    ]);
    return { create: mod.createPiperPhonemize, compiled: await WebAssembly.compile(wasm), data };
  })().catch(e => { phonP = null; throw e; });
}
async function phonemize(text, espeakVoice) {
  const p = await loadPhonemizer();
  return new Promise((resolve, reject) => {
    let done = false;
    p.create({
      noInitialRun: true,
      print: line => { if (done) return; done = true; try { resolve(JSON.parse(line).phoneme_ids); } catch (e) { reject(e); } },
      printErr: () => {},
      instantiateWasm: (imports, ok) => { WebAssembly.instantiate(p.compiled, imports).then(inst => ok(inst, p.compiled), reject); return {}; },
      getPreloadedPackage: () => p.data,
      locateFile: u => u.endsWith('.wasm') ? PHONEMIZE_BASE + '.wasm' : u.endsWith('.data') ? PHONEMIZE_BASE + '.data' : u,
    }).then(m => {
      m.callMain(['-l', espeakVoice, '--input', JSON.stringify([{ text }]), '--espeak_data', '/espeak-ng-data']);
      setTimeout(() => { if (!done) reject(new Error('Pronunciation step produced no output')); }, 2000);
    }, reject);
  });
}
const piperPath = key => { const [lang, name, q] = key.split('-'); return `${lang.split('_')[0]}/${lang}/${name}/${q}/${key}.onnx`; };

function loadPiper(key) {
  if (piperModels.has(key)) return piperModels.get(key);
  const p = (async () => {
    const [ort] = await Promise.all([loadOrt(), loadPhonemizer()]);
    const path = piperPath(key);
    const cfg = JSON.parse(new TextDecoder().decode(await fetchCached(PIPER_HF + path + '.json', key + ' settings', 'piper')));
    const model = await fetchCached(PIPER_HF + path, 'voice ' + key, 'piper');
    const session = await ort.InferenceSession.create(model, { executionProviders: ['wasm'] });
    return { cfg, session, ort };
  })();
  piperModels.set(key, p);
  p.then(() => {
    post({ type: 'ready', engine: 'piper', key });
    // Keep memory in check: hold at most 3 Piper voices at once.
    while (piperModels.size > 3) {
      const [oldKey, oldP] = piperModels.entries().next().value;
      piperModels.delete(oldKey);
      oldP.then(m => m.session.release && m.session.release()).catch(() => {});
    }
  }, () => piperModels.delete(key));
  return p;
}
async function synthPiper(text, key, speaker) {
  const m = await loadPiper(key);
  piperModels.delete(key); piperModels.set(key, Promise.resolve(m)); // mark as recently used
  const { cfg, session, ort } = m;
  const ids = await phonemize(text, cfg.espeak.voice);
  const inf = cfg.inference || {};
  const feeds = {
    input: new ort.Tensor('int64', BigInt64Array.from(ids, BigInt), [1, ids.length]),
    input_lengths: new ort.Tensor('int64', BigInt64Array.from([BigInt(ids.length)]), [1]),
    scales: new ort.Tensor('float32', Float32Array.from([inf.noise_scale ?? 0.667, inf.length_scale ?? 1, inf.noise_w ?? 0.8]), [3]),
  };
  if (cfg.num_speakers > 1) feeds.sid = new ort.Tensor('int64', BigInt64Array.from([BigInt(Math.min(speaker | 0, cfg.num_speakers - 1))]), [1]);
  const out = await session.run(feeds);
  const pcm = out.output.data;
  return toWav(trim(pcm, cfg.audio.sample_rate), cfg.audio.sample_rate);
}

// ---------- job queue ----------
const queue = [];
let busy = false;
async function pump() {
  if (busy) return;
  busy = true;
  while (queue.length) {
    const job = queue.shift();
    try {
      const blob = job.engine === 'kokoro' ? await synthKokoro(job.text, job.voice) : await synthPiper(job.text, job.key, job.speaker);
      post({ type: 'audio', id: job.id, blob });
    } catch (e) {
      post({ type: 'error', id: job.id, message: (e && e.message) || String(e) });
    }
  }
  busy = false;
}

self.onmessage = async e => {
  const m = e.data;
  if (m.type === 'synth') {
    if (m.urgent) queue.unshift(m); else queue.push(m);
    pump();
  } else if (m.type === 'clear') {
    for (const j of queue.splice(0)) post({ type: 'cancelled', id: j.id });
  } else if (m.type === 'load') {
    try {
      if (m.engine === 'kokoro') await loadKokoro(); else await loadPiper(m.key);
      post({ type: 'loaded', id: m.id, engine: m.engine, device: m.engine === 'kokoro' ? kokoroDevice : 'wasm' });
    } catch (err) {
      post({ type: 'error', id: m.id, message: (err && err.message) || String(err) });
    }
  }
};
