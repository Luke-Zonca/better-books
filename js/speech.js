// Speech controller: one interface over device voices (Web Speech API)
// and neural voices (Kokoro / Piper running in tts-worker.js).
import { parseSpec, deviceVoiceFor } from './voices.js';

// 50 ms of silence as a WAV data URI, used to unlock audio on the first tap.
const SILENCE = 'data:audio/wav;base64,UklGRkQDAABXQVZFZm10IBAAAAABAAEAgD4AAAB9AAACABAAZGF0YSADAAA' + 'A'.repeat(1068);

export class Speech extends EventTarget {
  constructor() {
    super();
    this.rate = 1;
    this.worker = null;
    this.jobs = new Map();      // job id -> {resolve, reject}
    this.cache = new Map();     // spec|text -> Promise<objectURL>
    this.loads = new Map();     // engine/key -> Promise
    this.audio = new Audio();
    this.audio.preload = 'auto';
    this.cur = null;            // {spec, text, resolve, reject, kind}
    this.paused = false;
    this.nextId = 1;
  }

  emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }

  ensureWorker() {
    if (this.worker) return this.worker;
    this.worker = new Worker(new URL('./tts-worker.js', import.meta.url), { type: 'module' });
    this.worker.onmessage = e => {
      const m = e.data;
      if (m.type === 'progress') return this.emit('progress', m);
      if (m.type === 'ready') return this.emit('ready', m);
      const job = this.jobs.get(m.id);
      if (!job) return;
      this.jobs.delete(m.id);
      if (m.type === 'audio') job.resolve(URL.createObjectURL(m.blob));
      else if (m.type === 'loaded') job.resolve(m);
      else if (m.type === 'cancelled') job.reject(Object.assign(new Error('cancelled'), { cancelled: true }));
      else job.reject(new Error(m.message));
    };
    this.worker.onerror = e => {
      const err = new Error('The voice engine crashed' + (e.message ? ': ' + e.message : ''));
      for (const j of this.jobs.values()) j.reject(err);
      this.jobs.clear();
      this.worker = null;
      this.loads.clear();
      this.emit('error', err);
    };
    return this.worker;
  }

  call(msg) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.jobs.set(id, { resolve, reject });
      this.ensureWorker().postMessage({ ...msg, id });
    });
  }

  // Download / initialise the model a voice needs. Resolves when it can speak.
  load(spec) {
    const s = parseSpec(spec);
    if (s.engine === 'device') return Promise.resolve();
    const k = s.engine === 'kokoro' ? 'kokoro' : 'piper:' + s.key;
    if (!this.loads.has(k)) {
      const p = this.call({ type: 'load', engine: s.engine, key: s.key });
      p.settled = false;
      p.then(() => { p.settled = true; }, () => this.loads.delete(k));
      this.loads.set(k, p);
    }
    return this.loads.get(k);
  }
  isLoaded(spec) {
    const s = parseSpec(spec);
    if (s.engine === 'device') return true;
    const p = this.loads.get(s.engine === 'kokoro' ? 'kokoro' : 'piper:' + s.key);
    return !!(p && p.settled);
  }

  synth(spec, text, urgent = false) {
    const key = spec + '|' + text;
    if (this.cache.has(key)) return this.cache.get(key);
    const s = parseSpec(spec);
    const p = this.call({ type: 'synth', engine: s.engine, voice: s.id, key: s.key, speaker: s.speaker, text, urgent });
    p.catch(() => this.cache.delete(key));
    this.cache.set(key, p);
    // Keep the audio cache bounded.
    if (this.cache.size > 80) {
      const [oldKey, oldP] = this.cache.entries().next().value;
      this.cache.delete(oldKey);
      oldP.then(u => setTimeout(() => URL.revokeObjectURL(u), 60000), () => {});
    }
    return p;
  }

  prefetch(items) {
    for (const { spec, text } of items) if (parseSpec(spec).engine !== 'device') this.synth(spec, text).catch(() => {});
  }
  clearQueue() {
    if (this.worker) this.worker.postMessage({ type: 'clear' });
  }

  // Speak one segment. Resolves when finished; rejects with {stopped:true} if stopped.
  speak(spec, text) {
    this.stop();
    return new Promise((resolve, reject) => {
      this.cur = { spec, text, resolve, reject };
      this.paused = false;
      this.start();
    });
  }

  start() {
    const cur = this.cur;
    if (!cur) return;
    const s = parseSpec(cur.spec);
    if (s.engine === 'device') {
      if (!('speechSynthesis' in window)) return cur.reject(new Error('This browser has no built-in speech. Pick a natural voice instead.'));
      const u = new SpeechSynthesisUtterance(cur.text);
      const v = deviceVoiceFor(cur.spec);
      if (v) { u.voice = v; u.lang = v.lang; }
      u.rate = this.rate;
      u.onend = () => { if (this.cur === cur && !this.paused) this.finish(); };
      u.onerror = e => { if (this.cur === cur && !this.paused && e.error !== 'interrupted' && e.error !== 'canceled') this.finish(); };
      cur.utter = u;
      speechSynthesis.cancel();
      speechSynthesis.speak(u);
      return;
    }
    let waiting = true;
    setTimeout(() => { if (waiting && this.cur === cur) this.emit('buffering', true); }, 250);
    this.synth(cur.spec, cur.text, true).then(url => {
      waiting = false;
      this.emit('buffering', false);
      if (this.cur !== cur) return;
      const a = this.audio;
      a.src = url;
      a.playbackRate = this.rate;
      a.preservesPitch = true;
      a.onended = () => { if (this.cur === cur) this.finish(); };
      a.onerror = () => { if (this.cur === cur) this.fail(new Error('Your browser could not play the generated audio.')); };
      if (!this.paused) a.play().catch(err => {
        if (this.cur !== cur || err.name === 'AbortError') return;
        if (err.name === 'NotAllowedError') err = new Error('The browser blocked sound. Press play again to start listening.');
        this.fail(err);
      });
    }, err => {
      waiting = false;
      this.emit('buffering', false);
      if (this.cur !== cur || err.cancelled) return;
      this.fail(err);
    });
  }

  // Call from inside a click/tap handler. Safari only lets an audio element play
  // later (after a model download, say) if it first played during a user gesture.
  unlock() {
    if (this.unlocked) return;
    this.unlocked = true;
    const a = this.audio;
    a.src = SILENCE;
    a.play().then(() => a.pause(), () => { this.unlocked = false; });
    if ('speechSynthesis' in window) { const u = new SpeechSynthesisUtterance(' '); u.volume = 0; speechSynthesis.speak(u); }
  }

  finish() { const c = this.cur; this.cur = null; if (c) c.resolve(); }
  fail(err) { const c = this.cur; this.cur = null; if (c) c.reject(err); }

  pause() {
    if (!this.cur || this.paused) return;
    this.paused = true;
    if (parseSpec(this.cur.spec).engine === 'device') speechSynthesis.cancel(); // restarted on resume: more reliable than speechSynthesis.pause()
    else this.audio.pause();
  }
  resume() {
    if (!this.cur || !this.paused) return;
    this.paused = false;
    if (parseSpec(this.cur.spec).engine === 'device') this.start();
    else if (this.audio.src) this.audio.play().catch(() => {});
    else this.start();
  }
  stop() {
    const c = this.cur;
    this.cur = null;
    this.paused = false;
    if ('speechSynthesis' in window) speechSynthesis.cancel();
    this.audio.onended = this.audio.onerror = null;
    this.audio.pause();
    if (c) c.reject(Object.assign(new Error('stopped'), { stopped: true }));
  }
  setRate(r) {
    this.rate = r;
    this.audio.playbackRate = r;
    if (this.cur && !this.paused && parseSpec(this.cur.spec).engine === 'device') this.start();
  }
}

