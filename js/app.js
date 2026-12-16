import * as store from './store.js';
import { parseText, parseEpub, isScript, splitSpeaker, sentences } from './parse.js';
import { KOKORO, PIPER, PIPER_MULTI, setDeviceVoices, getDeviceVoices, describe, parseSpec, castPool, totalVoiceCount } from './voices.js';
import { Speech } from './speech.js';
import { SAMPLES } from './samples.js';

const $ = id => document.getElementById(id);
const el = (tag, attrs = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'style') e.style.cssText = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k != null) e.append(k.nodeType ? k : document.createTextNode(k));
  return e;
};
const icon = name => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); const u = document.createElementNS('http://www.w3.org/2000/svg', 'use'); u.setAttribute('href', '#i-' + name); s.append(u); return s; };
const sleep = ms => new Promise(r => setTimeout(r, ms));

const DEFAULT_PREFS = { theme: 'auto', font: 'serif', size: 20, lh: 1.75, measure: 34, justify: false, follow: true, rate: 1, voice: 'kokoro:af_heart' };
const PALETTE = ['#2f5d62', '#7a3e48', '#3d4a7a', '#5b6b3a', '#8a5a2b', '#4b3f6b', '#2d5470', '#7d4e2d', '#3e6455', '#6b3a5a'];
const PREVIEW_TEXT = 'Once upon a time, in a quiet house at the edge of the woods, there lived someone who loved a good story.';

const S = {
  prefs: store.loadPrefs(DEFAULT_PREFS),
  book: null, content: null, marks: [], speakers: [],
  chapter: 0, segs: [], segIdx: 0,
  playing: false, paused: false, token: 0,
  userScrollAt: 0, autoScrollUntil: 0,
  sleepTimer: null, gutterP: null,
};
const speech = new Speech();
speech.rate = S.prefs.rate;

// ================= Utilities =================
let toastTimer;
function toast(msg, err = false, ms = 3800) {
  const t = $('toast');
  t.textContent = msg; t.className = 'toast' + (err ? ' err' : ''); t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, ms);
}
const hashColor = s => PALETTE[[...s].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7) % PALETTE.length];
const savePrefs = () => store.savePrefs(S.prefs);
function timeAgo(t) {
  if (!t) return '';
  const m = (Date.now() - t) / 60000;
  if (m < 1) return 'just now';
  if (m < 60) return `${Math.round(m)} min ago`;
  if (m < 1440) return `${Math.round(m / 60)} h ago`;
  const d = Math.round(m / 1440);
  return d === 1 ? 'yesterday' : d < 30 ? `${d} days ago` : new Date(t).toLocaleDateString();
}
function fmtDur(min) {
  if (min < 1) return 'under a minute';
  if (min < 60) return `${Math.round(min)} min`;
  const h = Math.floor(min / 60), m = Math.round(min % 60);
  return `${h} h${m ? ' ' + m + ' min' : ''}`;
}

// Fraction of the book before a position, by characters.
function progressOf(meta, pos, content) {
  if (!meta || !pos) return 0;
  const ch = meta.chapters;
  let before = 0;
  for (let i = 0; i < Math.min(pos.c, ch.length); i++) before += ch[i].chars;
  const cur = ch[pos.c];
  if (cur) {
    if (content) { const ps = content.chapters[pos.c].paras; for (let i = 0; i < Math.min(pos.p, ps.length); i++) before += ps[i].length; }
    else before += cur.chars * Math.min(1, pos.p / Math.max(1, cur.n));
  }
  return Math.min(1, before / Math.max(1, meta.totalChars));
}

function coverEl(meta) {
  const c = el('div', { class: 'cover', style: `--c:${meta.color || hashColor(meta.title)}` });
  if (meta.cover instanceof Blob) {
    const img = el('img', { alt: '', loading: 'lazy' });
    img.src = URL.createObjectURL(meta.cover);
    img.onload = () => URL.revokeObjectURL(img.src);
    c.append(img);
  } else {
    c.append(el('div', { class: 'gen' }, el('div', {}, el('b', { text: meta.title }), el('hr')), el('i', { text: meta.author || '' })));
  }
  return c;
}

// ================= Theme & typography =================
function applyPrefs() {
  const p = S.prefs, root = document.documentElement;
  if (p.theme === 'auto') delete root.dataset.theme; else root.dataset.theme = p.theme;
  root.style.setProperty('--read-font', `var(--${p.font})`);
  root.style.setProperty('--size', p.size + 'px');
  root.style.setProperty('--lh', p.lh);
  root.style.setProperty('--measure', p.measure + 'em');
  root.style.setProperty('--align', p.justify ? 'justify' : 'left');
  document.querySelectorAll('#typePop [data-theme]').forEach(b => b.classList.toggle('on', b.dataset.theme === p.theme));
  document.querySelectorAll('#typePop [data-font]').forEach(b => b.classList.toggle('on', b.dataset.font === p.font));
  $('optSize').value = p.size; $('optSizeOut').value = p.size + 'px';
  $('optLh').value = p.lh; $('optLhOut').value = (+p.lh).toFixed(2);
  $('optMeasure').value = p.measure; $('optMeasureOut').value = p.measure;
  $('optJustify').checked = p.justify; $('optFollow').checked = p.follow;
  $('rate').value = String(p.rate);
}

// ================= Library =================
async function showLibrary() {
  stopPlayback();
  closeAll();
  $('reader').hidden = true;
  $('library').hidden = false;
  document.title = 'Better Books';
  S.book = null; S.content = null;
  history.replaceState(null, '', location.pathname);
  await renderLibrary();
  window.scrollTo(0, 0);
}

async function renderLibrary() {
  const books = await store.listBooks();
  const shelf = $('shelf');
  shelf.replaceChildren();
  $('bookCount').textContent = books.length ? `${books.length} book${books.length > 1 ? 's' : ''}` : '';

  // Continue reading
  const hero = $('hero');
  hero.replaceChildren();
  const lastId = store.lastBookId();
  const last = books.find(b => b.id === lastId) || books.find(b => store.loadPosition(b.id));
  if (last) {
    const pos = store.loadPosition(last.id) || { c: 0, p: 0 };
    const pct = progressOf(last, pos);
    const chTitle = last.chapters[pos.c]?.title || '';
    let excerpt = '';
    try { const content = await store.getContent(last.id); excerpt = content?.chapters[pos.c]?.paras[pos.p] || ''; } catch {}
    const actions = el('div', { class: 'hero-actions' },
      el('button', { class: 'btn primary', onclick: () => openBook(last.id) }, icon('play'), pos.at ? 'Continue reading' : 'Start reading'),
      el('button', { class: 'btn', onclick: () => openBook(last.id, { listen: true }) }, icon('voice'), 'Listen'));
    hero.append(el('section', { class: 'hero', 'aria-label': 'Continue reading' },
      coverEl(last),
      el('div', {},
        el('p', { class: 'hero-kicker', text: pos.at ? 'Continue reading' : 'Up next' }),
        el('h2', { text: last.title }),
        last.author ? el('p', { class: 'by', text: last.author }) : null,
        el('p', { class: 'where', text: `${chTitle}${chTitle ? ' · ' : ''}${Math.round(pct * 100)}% read${pos.at ? ' · ' + timeAgo(pos.at) : ''}` }),
        el('div', { class: 'bar' }, el('i', { style: `width:${pct * 100}%` })),
        excerpt ? el('p', { class: 'excerpt', text: excerpt }) : null,
        actions)));
  }

  for (const b of books) {
    const pos = store.loadPosition(b.id);
    const pct = progressOf(b, pos);
    const card = el('div', { class: 'book' },
      el('button', { class: 'open', 'aria-label': `Open ${b.title}`, onclick: () => openBook(b.id) }),
      coverEl(b),
      el('button', { class: 'icon-btn more', title: 'Options', 'aria-label': `Options for ${b.title}`, onclick: e => { e.stopPropagation(); bookMenu(b); } }, icon('more')),
      el('div', { class: 'meta' },
        el('b', { text: b.title }),
        el('span', { text: pos ? `${Math.round(pct * 100)}% · ${timeAgo(pos.at)}` : (b.author || 'Not started') }),
        pos ? el('div', { class: 'bar' }, el('i', { style: `width:${pct * 100}%` })) : null));
    shelf.append(card);
  }
  // Samples not yet added
  for (const s of SAMPLES) {
    if (books.some(b => b.sample === s.sample)) continue;
    shelf.append(el('div', { class: 'book' },
      el('button', { class: 'open', 'aria-label': `Add sample: ${s.title}`, onclick: () => addSample(s) }),
      el('span', { class: 'tag', text: 'Free sample' }),
      coverEl({ title: s.title, author: s.author, color: s.color }),
      el('div', { class: 'meta' }, el('b', { text: s.title }), el('span', { text: s.author }))));
  }
}

function bookMenu(b) {
  const choice = prompt(`“${b.title}”\n\nType a new title to rename it, or type DELETE to remove it from your library.`, b.title);
  if (choice == null) return;
  if (choice.trim().toUpperCase() === 'DELETE') {
    if (!confirm(`Remove “${b.title}”, its bookmarks and your saved place? This cannot be undone.`)) return;
    store.deleteBook(b.id).then(() => { toast('Removed from your library.'); renderLibrary(); });
  } else if (choice.trim() && choice.trim() !== b.title) {
    b.title = choice.trim();
    store.updateBook(b).then(renderLibrary);
  }
}

// ================= Adding books =================
async function addParsed(parsed, extra = {}) {
  const chapters = parsed.chapters.filter(c => c.paras.length);
  const meta = {
    id: store.uid(),
    title: parsed.title || 'Untitled',
    author: parsed.author || '',
    addedAt: Date.now(),
    openedAt: 0,
    color: extra.color || hashColor(parsed.title || 'x'),
    cover: parsed.cover || null,
    chapters: chapters.map(c => ({ title: c.title, n: c.paras.length, chars: c.paras.reduce((a, p) => a + p.length, 0) })),
    script: isScript(chapters),
    voice: null,
    cast: {},
    ...extra,
  };
  meta.totalChars = meta.chapters.reduce((a, c) => a + c.chars, 0);
  await store.saveBook(meta, { id: meta.id, chapters });
  return meta.id;
}

async function addSample(s) {
  const id = await addParsed(s, { sample: s.sample, color: s.color });
  openBook(id);
}

async function importFiles(files) {
  let lastId = null;
  for (const f of files) {
    try {
      if (f.size > 60 * 1024 * 1024) throw new Error('That file is over 60 MB.');
      let parsed;
      if (/\.epub$/i.test(f.name) || f.type === 'application/epub+zip') {
        toast(`Opening ${f.name}…`, false, 10000);
        parsed = await parseEpub(f);
      } else if (/\.(txt|text|md)$/i.test(f.name) || f.type.startsWith('text/')) {
        parsed = parseText(await f.text(), f.name);
      } else throw new Error('Choose an .epub or .txt file.');
      lastId = await addParsed(parsed);
      toast(`Added “${parsed.title}” to your library.`);
    } catch (e) {
      console.error(e);
      toast(`Couldn't add ${f.name}: ${e.message}`, true, 6000);
    }
  }
  if (lastId) { if (files.length === 1) openBook(lastId); else renderLibrary(); }
}

// ================= Reader =================
async function openBook(id, opts = {}) {
  const [meta, content, marks] = await Promise.all([store.getBook(id), store.getContent(id), store.listMarks(id)]);
  if (!meta || !content) { toast('That book could not be found.', true); return renderLibrary(); }
  meta.openedAt = Date.now();
  store.updateBook(meta);
  S.book = meta; S.content = content; S.marks = marks;
  S.speakers = [];
  if (meta.script) {
    for (const ch of content.chapters) for (const p of ch.paras) { const sp = splitSpeaker(p); if (sp && sp.who !== 'NARRATOR' && !S.speakers.includes(sp.who)) S.speakers.push(sp.who); }
  }
  $('library').hidden = true;
  $('reader').hidden = false;
  $('rTitle').textContent = meta.title;
  document.title = meta.title + ' · Better Books';
  history.replaceState(null, '', '#book=' + id);
  updateVoiceUI();
  updateMarkCount();
  const pos = store.loadPosition(id) || { c: 0, p: 0, s: 0 };
  const c = Math.min(pos.c, content.chapters.length - 1);
  renderChapter(c, { p: pos.p, s: pos.s, scroll: pos.p > 0 ? 'para' : 'top' });
  store.savePosition(id, { c, p: pos.p, s: pos.s });
  showChrome();
  if (opts.listen) play();
}

function chapterHeading(c) {
  const title = S.content.chapters[c].title || '';
  const n = S.content.chapters.length;
  const parts = title.split(' · ');
  if (parts.length > 1) return { kicker: parts[0], title: parts.slice(1).join(' · ') };
  if (/^(chapter|part|book|act|section|letter|stave)\b/i.test(title) && title.length < 24) return { kicker: n > 1 ? `${c + 1} of ${n}` : '', title };
  return { kicker: n > 1 ? `Chapter ${c + 1}` : '', title };
}

function renderChapter(c, at = {}) {
  S.chapter = c;
  const ch = S.content.chapters[c];
  const text = $('text');
  text.classList.toggle('script', !!S.book.script);
  const frag = document.createDocumentFragment();
  const h = chapterHeading(c);
  frag.append(el('header', { class: 'ch-head' },
    h.kicker ? el('div', { class: 'ch-kicker', text: h.kicker }) : null,
    el('h1', { text: h.title }),
    el('div', { class: 'ornament', 'aria-hidden': 'true', text: '❦' })));

  S.segs = [];
  ch.paras.forEach((raw, p) => {
    const sp = S.book.script ? splitSpeaker(raw) : null;
    const body = sp ? sp.text : raw;
    const para = el('p', { 'data-p': p, class: (p === 0 && !S.book.script ? 'first' : '') + (isMarked(c, p) ? ' marked' : '') });
    if (sp && sp.who !== 'NARRATOR') para.append(el('span', { class: 'who', text: sp.who.toLowerCase() }));
    sentences(body).forEach((t, s) => {
      para.append(el('span', { class: 's', 'data-s': s, text: t }));
      S.segs.push({ p, s, text: t.trim(), who: sp && sp.who !== 'NARRATOR' ? sp.who : null });
    });
    frag.append(para);
  });
  text.replaceChildren(frag);

  // Next / previous chapter
  const nav = $('chapterNav');
  nav.replaceChildren();
  if (c < S.content.chapters.length - 1) {
    nav.append(el('button', { class: 'next', onclick: () => goChapter(c + 1) },
      el('small', { text: 'Next chapter' }), el('b', { text: chapterHeading(c + 1).title })));
  } else {
    nav.append(el('p', { class: 'end', text: '— The End —' }), el('button', { class: 'btn', onclick: showLibrary }, 'Back to library'));
  }
  if (c > 0) nav.append(el('button', { class: 'prev', onclick: () => goChapter(c - 1) }, '← ' + chapterHeading(c - 1).title));

  $('rChapter').textContent = ch.title;
  S.segIdx = segIndexFor(at.p || 0, at.s || 0);
  if (at.scroll === 'para') requestAnimationFrame(() => scrollToPara(at.p || 0, 'auto'));
  else if (at.scroll !== 'none') window.scrollTo({ top: 0, behavior: 'auto' });
  updateProgress();
  if (!$('tocDrawer').hidden) renderToc();
}

function segIndexFor(p, s = 0) {
  let best = 0;
  for (let i = 0; i < S.segs.length; i++) {
    if (S.segs[i].p < p || (S.segs[i].p === p && S.segs[i].s <= s)) best = i; else break;
  }
  return best;
}

function goChapter(c) {
  const wasPlaying = S.playing && !S.paused;
  stopPlayback();
  renderChapter(c, { p: 0, s: 0, scroll: 'top' });
  savePos();
  if (wasPlaying) play();
}

function scrollToPara(p, behavior = 'smooth', flash = false) {
  const node = $('text').querySelector(`p[data-p="${p}"]`);
  if (!node) return;
  S.autoScrollUntil = Date.now() + 900;
  const y = node.getBoundingClientRect().top + window.scrollY - window.innerHeight * 0.28;
  window.scrollTo({ top: Math.max(0, y), behavior });
  if (flash) { node.classList.remove('flash'); void node.offsetWidth; node.classList.add('flash'); }
}

function currentPara() {
  if (S.playing || S.paused) return S.segs[S.segIdx]?.p ?? 0;
  return visiblePara();
}
function visiblePara() {
  const text = $('text');
  const r = text.getBoundingClientRect();
  const x = r.left + r.width / 2;
  for (const y of [0.3, 0.4, 0.5, 0.2]) {
    const hit = document.elementFromPoint(x, window.innerHeight * y);
    const p = hit && hit.closest && hit.closest('#text p[data-p]');
    if (p) return +p.dataset.p;
  }
  // Fallback: first paragraph below the top bar
  for (const p of text.querySelectorAll('p[data-p]')) if (p.getBoundingClientRect().bottom > 120) return +p.dataset.p;
  return 0;
}

function savePos() {
  if (!S.book) return;
  const seg = S.segs[S.segIdx];
  store.savePosition(S.book.id, { c: S.chapter, p: seg ? seg.p : 0, s: seg ? seg.s : 0 });
  updateProgress();
}

function updateProgress() {
  if (!S.book) return;
  const seg = S.segs[S.segIdx];
  const pct = progressOf(S.book, { c: S.chapter, p: seg ? seg.p : 0 }, S.content);
  $('progressFill').style.width = (pct * 100).toFixed(2) + '%';
  if (!S.playing) setStatus(`${Math.round(pct * 100)}% · ${fmtDur((S.book.totalChars * (1 - pct)) / 5.6 / (165 * S.prefs.rate))} left`);
}

// ================= Voices for segments =================
const narrator = () => S.book?.voice || S.prefs.voice;
function castVoice(who) {
  if (S.book.cast && S.book.cast[who]) return S.book.cast[who];
  const pool = castPool(narrator());
  const i = S.speakers.indexOf(who);
  return pool.length ? pool[(i < 0 ? 0 : i) % pool.length] : narrator();
}
const segSpec = seg => (seg.who ? castVoice(seg.who) : narrator());

// ================= Playback =================
function setStatus(t) { $('plStatus').textContent = t; }
function setPlayIcon() {
  const b = $('playBtn');
  const on = S.playing && !S.paused;
  b.querySelector('use').setAttribute('href', on ? '#i-pause' : '#i-play');
  b.setAttribute('aria-label', on ? 'Pause' : 'Play');
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = on ? 'playing' : (S.playing ? 'paused' : 'none');
}

async function play() {
  if (!S.book) return;
  speech.unlock();
  if (S.playing && S.paused) { S.paused = false; speech.resume(); setPlayIcon(); setStatus('Reading'); return; }
  if (S.playing) return;
  // If the reader scrolled away from the saved spot, start where they are looking.
  if (!S.paused && Date.now() - S.userScrollAt < 120000) {
    const vp = visiblePara();
    const cur = S.segs[S.segIdx]?.p ?? 0;
    if (Math.abs(vp - cur) > 2) S.segIdx = segIndexFor(vp, 0);
  }
  const token = ++S.token;
  S.playing = true; S.paused = false;
  setPlayIcon();
  setMediaSession();
  loop(token);
}

async function ensureLoaded(spec, token) {
  if (speech.isLoaded(spec)) return true;
  const d = describe(spec);
  $('playBtn').classList.add('busy');
  setStatus(d.engine === 'kokoro' ? 'Loading natural voices…' : `Loading ${d.name}…`);
  try { await speech.load(spec); return token === S.token; }
  catch (e) {
    if (token === S.token) { toast(`Couldn't load ${d.name}: ${e.message}`, true, 7000); stopPlayback(); }
    return false;
  } finally { $('playBtn').classList.remove('busy'); }
}

async function loop(token) {
  while (token === S.token) {
    if (S.segIdx >= S.segs.length) {
      if (S.sleepTimer === 'chapter') { stopPlayback(); setSleep(''); toast('Sleep timer: stopped at the end of the chapter.'); return; }
      if (S.chapter < S.content.chapters.length - 1) {
        renderChapter(S.chapter + 1, { p: 0, s: 0, scroll: 'top' });
        await sleep(900);
        continue;
      }
      stopPlayback(); toast('You reached the end of the book.'); return;
    }
    const seg = S.segs[S.segIdx];
    const spec = segSpec(seg);
    highlight();
    savePos();
    if (!(await ensureLoaded(spec, token))) return;
    while (S.paused && token === S.token) await sleep(120);
    if (token !== S.token) return;
    // Generate the next few sentences while this one plays.
    speech.prefetch(S.segs.slice(S.segIdx + 1, S.segIdx + 4).map(s => ({ spec: segSpec(s), text: s.text })));
    setStatus('Reading');
    try {
      await speech.speak(spec, seg.text);
    } catch (e) {
      if (e.stopped || token !== S.token) return;
      console.error(e);
      toast('The voice stopped: ' + e.message, true, 6000);
      stopPlayback();
      return;
    }
    if (token !== S.token) return;
    const next = S.segs[S.segIdx + 1];
    await sleep((!next ? 700 : next.p !== seg.p ? 420 : 110) / S.prefs.rate);
    while (S.paused && token === S.token) await sleep(120);
    if (token !== S.token) return;
    S.segIdx++;
  }
}

function pause() {
  if (!S.playing || S.paused) return;
  S.paused = true;
  speech.pause();
  setPlayIcon();
  setStatus('Paused');
}
function togglePlay() { if (S.playing && !S.paused) pause(); else play(); }

function stopPlayback() {
  S.token++;
  const was = S.playing;
  S.playing = false; S.paused = false;
  speech.stop();
  speech.clearQueue();
  $('playBtn').classList.remove('busy');
  setPlayIcon();
  if (was) updateProgress();
}

function jumpTo(idx, autoplay) {
  idx = Math.max(0, Math.min(S.segs.length - 1, idx));
  const wasPlaying = S.playing && !S.paused;
  if (S.playing) stopPlayback();
  S.segIdx = idx;
  highlight(true);
  savePos();
  if (wasPlaying || autoplay) play();
}

function highlight(forceScroll) {
  const seg = S.segs[S.segIdx];
  $('text').querySelectorAll('.s.now').forEach(n => n.classList.remove('now'));
  if (!seg) return;
  const node = $('text').querySelector(`p[data-p="${seg.p}"] .s[data-s="${seg.s}"]`);
  if (!node) return;
  node.classList.add('now');
  if (!S.prefs.follow && !forceScroll) return;
  if (!forceScroll && Date.now() - S.userScrollAt < 5000) return;
  const r = node.getBoundingClientRect();
  if (r.top < window.innerHeight * 0.18 || r.bottom > window.innerHeight * 0.68) {
    S.autoScrollUntil = Date.now() + 900;
    window.scrollTo({ top: r.top + window.scrollY - window.innerHeight * 0.32, behavior: 'smooth' });
  }
}

function setMediaSession() {
  if (!('mediaSession' in navigator) || !S.book) return;
  try {
    navigator.mediaSession.metadata = new MediaMetadata({ title: S.content.chapters[S.chapter].title, artist: S.book.author, album: S.book.title });
    navigator.mediaSession.setActionHandler('play', play);
    navigator.mediaSession.setActionHandler('pause', pause);
    navigator.mediaSession.setActionHandler('previoustrack', () => jumpTo(S.segIdx - 1));
    navigator.mediaSession.setActionHandler('nexttrack', () => jumpTo(S.segIdx + 1));
  } catch {}
}

let sleepTimeout = null;
function setSleep(v) {
  clearTimeout(sleepTimeout);
  S.sleepTimer = v || null;
  $('sleep').value = v || '';
  if (v && v !== 'chapter') {
    sleepTimeout = setTimeout(() => { pause(); setSleep(''); toast('Sleep timer: paused. Sweet dreams.'); }, +v * 60000);
    toast(`Sleep timer set for ${v} minutes.`);
  } else if (v === 'chapter') toast('Will stop at the end of this chapter.');
}

// ================= Bookmarks =================
const isMarked = (c, p) => S.marks.some(m => m.c === c && m.p === p);
async function toggleMark(p = currentPara()) {
  if (!S.book) return;
  const c = S.chapter;
  const existing = S.marks.find(m => m.c === c && m.p === p);
  const node = $('text').querySelector(`p[data-p="${p}"]`);
  if (existing) {
    await store.deleteMark(existing.id);
    S.marks = S.marks.filter(m => m !== existing);
    node?.classList.remove('marked');
    toast('Bookmark removed.');
  } else {
    const raw = S.content.chapters[c].paras[p] || '';
    const mark = { id: store.uid(), bookId: S.book.id, c, p, excerpt: raw.slice(0, 220), chapterTitle: S.content.chapters[c].title, note: '', createdAt: Date.now() };
    await store.saveMark(mark);
    S.marks.push(mark);
    S.marks.sort((a, b) => a.c - b.c || a.p - b.p);
    node?.classList.add('marked');
    toast('Bookmarked.');
  }
  updateMarkCount();
  if (!$('marksDrawer').hidden) renderMarks();
  updateGutter();
}
function updateMarkCount() {
  const b = $('markCount');
  b.hidden = !S.marks.length;
  b.textContent = S.marks.length;
}
function renderMarks() {
  const list = $('marksList');
  list.replaceChildren();
  if (!S.marks.length) {
    list.append(el('p', { class: 'empty', text: 'No bookmarks yet. Press B, or use the ribbon beside any paragraph, to keep your place or save a passage you love.' }));
    return;
  }
  for (const m of S.marks) {
    const note = el('textarea', { placeholder: 'Add a note…', 'aria-label': 'Note for this bookmark', rows: 1 });
    note.value = m.note || '';
    note.addEventListener('change', () => { m.note = note.value; store.saveMark(m); });
    list.append(el('div', { class: 'mark' },
      el('div', { class: 'where' }, el('span', { text: m.chapterTitle || `Chapter ${m.c + 1}` }), el('span', { text: new Date(m.createdAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) })),
      el('blockquote', { text: m.excerpt + (m.excerpt.length >= 220 ? '…' : ''), title: 'Go to this bookmark', onclick: () => goMark(m) }),
      note,
      el('div', { class: 'row' },
        el('button', { class: 'btn small', onclick: () => goMark(m) }, 'Go to'),
        el('button', { class: 'btn small ghost', onclick: async () => { await store.deleteMark(m.id); S.marks = S.marks.filter(x => x !== m); if (m.c === S.chapter) $('text').querySelector(`p[data-p="${m.p}"]`)?.classList.remove('marked'); updateMarkCount(); renderMarks(); } }, 'Remove'))));
  }
}
function goMark(m) {
  closeAll();
  stopPlayback();
  if (m.c !== S.chapter) renderChapter(m.c, { p: m.p, s: 0, scroll: 'none' });
  S.segIdx = segIndexFor(m.p, 0);
  requestAnimationFrame(() => scrollToPara(m.p, 'smooth', true));
  savePos();
}

// ================= Table of contents =================
function renderToc() {
  const list = $('tocList');
  list.replaceChildren();
  const n = S.content.chapters.length;
  const pct = progressOf(S.book, { c: S.chapter, p: S.segs[S.segIdx]?.p || 0 }, S.content);
  $('tocMeta').textContent = `${n} ${n === 1 ? 'section' : 'chapters'} · ${Math.round(pct * 100)}% read · about ${fmtDur(S.book.totalChars / 5.6 / 250)} to read`;
  S.content.chapters.forEach((ch, i) => {
    const mins = S.book.chapters[i].chars / 5.6 / 250;
    list.append(el('li', { class: i === S.chapter ? 'cur' : i < S.chapter ? 'read' : '' },
      el('button', { onclick: () => { closeAll(); goChapter(i); } },
        el('span', { class: 'n', text: String(i + 1) }), el('span', { text: ch.title }), el('span', { class: 'pc', text: fmtDur(mins).replace(' min', 'm') }))));
  });
  requestAnimationFrame(() => list.querySelector('.cur')?.scrollIntoView({ block: 'center' }));
}

// ================= Voice drawer =================
let voiceFilter = 'all';
function updateVoiceUI() {
  const d = describe(narrator());
  $('voiceName').textContent = d.name + (d.engine === 'kokoro' ? ' · Kokoro' : d.engine === 'piper' ? ' · Piper' : '');
}
function chooseVoice(spec) {
  S.prefs.voice = spec; savePrefs();
  if (S.book) { S.book.voice = spec; store.updateBook(S.book); }
  updateVoiceUI();
  renderVoices();
  const wasPlaying = S.playing && !S.paused;
  if (S.playing) { stopPlayback(); if (wasPlaying) play(); }
  speech.load(spec).catch(() => {});
}

let previewToken = 0;
async function preview(spec, btn) {
  const my = ++previewToken;
  speech.unlock();
  if (S.playing) pause();
  const d = describe(spec);
  btn?.classList.add('busy');
  try {
    if (!speech.isLoaded(spec)) toast(d.engine === 'kokoro' ? 'Downloading Kokoro once (about 90 MB)…' : d.engine === 'piper' ? `Downloading ${d.name} once (about ${d.size || 63} MB)…` : '', false, 4000);
    await speech.load(spec);
    if (my !== previewToken) return;
    if (S.playing) stopPlayback();
    await speech.speak(spec, PREVIEW_TEXT);
  } catch (e) {
    if (!e.stopped) toast(`Couldn't play ${d.name}: ${e.message}`, true, 6000);
  } finally { btn?.classList.remove('busy'); }
}

function voiceRow(v, cur) {
  const tags = [v.accent, v.gender, v.license].filter(Boolean).map(t => el('span', { text: t }));
  if (v.top) tags.unshift(el('span', { class: 'top', text: 'Top pick' }));
  const pv = el('button', { class: 'icon-btn', title: `Preview ${v.name}`, 'aria-label': `Preview ${v.name}` }, icon('play'));
  pv.onclick = () => preview(v.spec, pv);
  return el('div', { class: 'voice' + (cur === v.spec ? ' cur' : '') },
    el('div', { class: 'vn' }, v.name),
    el('div', { class: 'tags' }, tags),
    v.note ? el('div', { class: 'note', text: v.note }) : null,
    el('div', { class: 'acts' }, pv,
      cur === v.spec ? el('span', { class: 'state', text: '✓ In use' }) : el('button', { class: 'btn', onclick: () => chooseVoice(v.spec) }, 'Use')));
}

function multiRow(m, cur) {
  const cs = cur && parseSpec(cur);
  const active = cs && cs.engine === 'piper' && cs.key === m.key;
  let picker;
  if (m.named) {
    picker = el('select', { 'aria-label': `Speaker for ${m.name}` }, m.named.map(([id, i, desc]) => el('option', { value: i, text: `${id.toUpperCase()} · ${desc}` })));
    if (active) picker.value = cs.speaker;
  } else {
    picker = el('input', { type: 'number', min: 1, max: m.speakers, value: active ? cs.speaker + 1 : 1, 'aria-label': `Reader number for ${m.name}` });
  }
  const spk = () => m.named ? +picker.value : Math.max(0, Math.min(m.speakers - 1, (+picker.value || 1) - 1));
  const spec = () => `piper:${m.key}#${spk()}`;
  const pv = el('button', { class: 'icon-btn', title: 'Preview', 'aria-label': `Preview ${m.name}` }, icon('play'));
  pv.onclick = () => preview(spec(), pv);
  const shuffle = m.named ? null : el('button', { class: 'btn small ghost', title: 'Pick a random reader', onclick: () => { picker.value = 1 + Math.floor(Math.random() * m.speakers); preview(spec(), pv); } }, 'Shuffle');
  return el('div', { class: 'voice' + (active ? ' cur' : '') },
    el('div', { class: 'vn' }, m.name),
    el('div', { class: 'tags' }, [m.accent, `${m.speakers} voices`, m.license].map(t => el('span', { text: t }))),
    el('div', { class: 'note', text: m.note }),
    el('div', { class: 'spk' }, m.named ? 'Speaker' : `Reader (1–${m.speakers})`, picker, shuffle),
    el('div', { class: 'acts' }, pv, el('button', { class: 'btn', onclick: () => chooseVoice(spec()) }, active ? 'Update' : 'Use')));
}

function renderVoices() {
  const list = $('voiceList');
  const cur = narrator();
  const q = $('voiceSearch').value.trim().toLowerCase();
  const pass = v => {
    if (q && !`${v.name} ${v.accent} ${v.gender} ${v.license} ${v.note || ''}`.toLowerCase().includes(q)) return false;
    if (voiceFilter === 'all') return true;
    if (voiceFilter === 'top') return v.top;
    if (voiceFilter === 'US') return /US|en-US/.test(v.accent);
    if (voiceFilter === 'UK') return /UK|Scottish|en-GB|Irish/.test(v.accent);
    return v.gender === voiceFilter;
  };
  const group = (title, blurb, rows) => rows.length ? el('section', { class: 'vgroup' }, el('h3', { text: title }), blurb ? el('p', { text: blurb }) : null, rows) : null;
  const multiPass = m => (!q || `${m.name} ${m.accent} ${m.note}`.toLowerCase().includes(q)) && (voiceFilter === 'all' || (voiceFilter === 'US' && /US|Mixed/.test(m.accent)) || (voiceFilter === 'UK' && /UK|Mixed/.test(m.accent)));
  list.replaceChildren(...[
    group('Most natural · Kokoro', `${KOKORO.length} voices, one 92 MB download, Apache 2.0. The most lifelike voices here.`, KOKORO.filter(pass).map(v => voiceRow(v, cur))),
    group('Open voices · Piper', 'Light and quick, each about 63 MB. Trained on public-domain and openly licensed recordings.', PIPER.filter(pass).map(v => voiceRow(v, cur))),
    group('Reader collections · Piper', 'One download holds many different readers. Pick a number, or shuffle until you find one you like.', PIPER_MULTI.filter(multiPass).map(m => multiRow(m, cur))),
    group('On this device', 'Built into your browser or operating system. Instant, no download. Quality varies by device.', getDeviceVoices().filter(pass).map(v => voiceRow(v, cur))),
  ].filter(Boolean));
  if (!list.children.length) list.append(el('p', { class: 'empty', text: 'No voices match.' }));
  renderCast();
}

function renderCast() {
  const box = $('castBox');
  if (!S.book || !S.book.script || !S.speakers.length) { box.hidden = true; return; }
  box.hidden = false;
  const options = [...new Set([...castPool(narrator()), ...Object.values(S.book.cast || {})])];
  box.replaceChildren(el('h3', { text: 'Character voices' }), ...S.speakers.map(who => {
    const sel = el('select', { 'aria-label': `Voice for ${who}` }, options.map(s => el('option', { value: s, text: describe(s).name })));
    sel.value = castVoice(who);
    sel.onchange = () => {
      S.book.cast = { ...(S.book.cast || {}), [who]: sel.value };
      store.updateBook(S.book);
      preview(sel.value);
    };
    return el('div', { class: 'cast-row' }, el('b', { text: who.toLowerCase() }), sel);
  }));
}

// ================= Drawers =================
function openDrawer(id) {
  closeAll();
  $(id).hidden = false;
  $('scrim').hidden = false;
  if (id === 'tocDrawer') renderToc();
  if (id === 'marksDrawer') renderMarks();
  if (id === 'voiceDrawer') renderVoices();
  $(id).querySelector('[data-close]')?.focus({ preventScroll: true });
}
function closeAll() {
  ['tocDrawer', 'marksDrawer', 'voiceDrawer', 'typePop'].forEach(i => { $(i).hidden = true; });
  $('scrim').hidden = true;
}
const anyOpen = () => ['tocDrawer', 'marksDrawer', 'voiceDrawer', 'typePop'].some(i => !$(i).hidden);

// ================= Chrome auto-hide & scroll tracking =================
let lastY = 0, hideTimer = null, scrollSaveTimer = null;
function showChrome() {
  $('topbar').classList.remove('away');
  $('player').classList.remove('away');
}
function onScroll() {
  if ($('reader').hidden) return;
  const y = window.scrollY;
  const now = Date.now();
  if (now > S.autoScrollUntil) S.userScrollAt = now;
  if (y > lastY + 6 && y > 200 && !anyOpen()) $('topbar').classList.add('away');
  else if (y < lastY - 6) showChrome();
  lastY = y;
  hideGutter();
  clearTimeout(scrollSaveTimer);
  scrollSaveTimer = setTimeout(() => {
    if (!S.playing && !S.paused && now > S.autoScrollUntil) {
      S.segIdx = segIndexFor(visiblePara(), 0);
      savePos();
    }
  }, 400);
}

// Margin tools beside the paragraph under the pointer
function updateGutter() {
  const g = $('gutter');
  if (S.gutterP == null) { g.hidden = true; return; }
  const node = $('text').querySelector(`p[data-p="${S.gutterP}"]`);
  if (!node) { g.hidden = true; return; }
  const r = node.getBoundingClientRect();
  g.style.left = (r.left + window.scrollX) + 'px';
  g.style.top = (r.top + window.scrollY - 4) + 'px';
  const marked = isMarked(S.chapter, S.gutterP);
  $('gMark').querySelector('use').setAttribute('href', marked ? '#i-mark-on' : '#i-mark');
  $('gMark').title = marked ? 'Remove bookmark' : 'Bookmark this paragraph';
  g.hidden = false;
}
function hideGutter() { S.gutterP = null; $('gutter').hidden = true; }

// ================= Events =================
function bind() {
  // Library
  $('addBtn').onclick = () => $('drop').scrollIntoView({ behavior: 'smooth', block: 'center' });
  $('chooseFile').onclick = () => $('fileInput').click();
  $('fileInput').onchange = e => { const files = [...e.target.files]; e.target.value = ''; if (files.length) importFiles(files); };
  $('pasteBtn').onclick = () => { $('pasteForm').reset(); $('pasteDlg').showModal(); };
  $('pasteDlg').addEventListener('close', async () => {
    if ($('pasteDlg').returnValue !== 'ok') return;
    const text = $('pText').value.trim();
    if (!text) return toast('Paste some text first.', true);
    const parsed = parseText(text);
    if ($('pTitle').value.trim()) parsed.title = $('pTitle').value.trim();
    if ($('pAuthor').value.trim()) parsed.author = $('pAuthor').value.trim();
    openBook(await addParsed(parsed));
  });
  $('libTheme').onclick = () => {
    const order = ['auto', 'paper', 'sepia', 'night'];
    S.prefs.theme = order[(order.indexOf(S.prefs.theme) + 1) % order.length];
    savePrefs(); applyPrefs();
    toast(`Theme: ${S.prefs.theme === 'auto' ? 'match my system' : S.prefs.theme}`, false, 1500);
  };
  document.querySelector('.brand').onclick = e => { e.preventDefault(); showLibrary(); };

  // Drag and drop anywhere on the library
  let dragDepth = 0;
  window.addEventListener('dragenter', e => { if ([...(e.dataTransfer?.types || [])].includes('Files')) { dragDepth++; document.body.classList.add('dragging'); } });
  window.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; document.body.classList.remove('dragging'); } });
  window.addEventListener('dragover', e => e.preventDefault());
  window.addEventListener('drop', e => {
    e.preventDefault(); dragDepth = 0; document.body.classList.remove('dragging');
    const files = [...(e.dataTransfer?.files || [])];
    if (files.length) importFiles(files);
  });

  // Reader top bar
  $('backBtn').onclick = showLibrary;
  $('tocBtn').onclick = () => openDrawer('tocDrawer');
  $('marksBtn').onclick = () => openDrawer('marksDrawer');
  $('addMarkBtn').onclick = () => toggleMark();
  $('typeBtn').onclick = () => { const open = $('typePop').hidden; closeAll(); $('typePop').hidden = !open; };
  $('scrim').onclick = closeAll;
  document.querySelectorAll('[data-close]').forEach(b => { b.onclick = closeAll; });

  // Typography
  document.querySelectorAll('#typePop [data-theme]').forEach(b => { b.onclick = () => { S.prefs.theme = b.dataset.theme; savePrefs(); applyPrefs(); }; });
  document.querySelectorAll('#typePop [data-font]').forEach(b => { b.onclick = () => { S.prefs.font = b.dataset.font; savePrefs(); applyPrefs(); }; });
  const keepPlace = fn => { const p = currentPara(); fn(); savePrefs(); applyPrefs(); requestAnimationFrame(() => scrollToPara(p, 'auto')); };
  $('optSize').oninput = e => keepPlace(() => { S.prefs.size = +e.target.value; });
  $('optLh').oninput = e => keepPlace(() => { S.prefs.lh = +e.target.value; });
  $('optMeasure').oninput = e => keepPlace(() => { S.prefs.measure = +e.target.value; });
  $('optJustify').onchange = e => { S.prefs.justify = e.target.checked; savePrefs(); applyPrefs(); };
  $('optFollow').onchange = e => { S.prefs.follow = e.target.checked; savePrefs(); };

  // Player
  $('playBtn').onclick = togglePlay;
  $('prevBtn').onclick = () => jumpTo(S.segIdx - 1);
  $('nextBtn').onclick = () => jumpTo(S.segIdx + 1);
  $('voiceBtn').onclick = () => openDrawer('voiceDrawer');
  $('rate').onchange = e => { S.prefs.rate = +e.target.value; savePrefs(); speech.setRate(S.prefs.rate); updateProgress(); };
  $('sleep').onchange = e => setSleep(e.target.value);

  // Voice drawer
  $('voiceSearch').oninput = renderVoices;
  $('voiceChips').onclick = e => {
    const b = e.target.closest('button[data-f]'); if (!b) return;
    voiceFilter = b.dataset.f;
    $('voiceChips').querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b));
    renderVoices();
  };

  // Text interactions
  const text = $('text');
  text.addEventListener('pointerover', e => {
    if (e.pointerType === 'touch') return;
    const p = e.target.closest('p[data-p]');
    if (p) { S.gutterP = +p.dataset.p; updateGutter(); }
  });
  $('page').addEventListener('pointerleave', e => { if (!$('gutter').contains(e.relatedTarget)) hideGutter(); });
  $('gPlay').onclick = () => { const p = S.gutterP; if (p != null) jumpTo(segIndexFor(p, 0), true); };
  $('gMark').onclick = () => { if (S.gutterP != null) toggleMark(S.gutterP); };
  // Double-click a sentence to read from it.
  text.addEventListener('dblclick', e => {
    const s = e.target.closest('.s'); if (!s) return;
    window.getSelection()?.removeAllRanges();
    jumpTo(segIndexFor(+s.parentElement.dataset.p, +s.dataset.s), true);
  });
  // Tap the page (outside text) to toggle the chrome on touch screens
  $('page').addEventListener('click', e => {
    if (e.target.closest('button, a, .s')) return;
    const away = $('topbar').classList.toggle('away');
    $('player').classList.toggle('away', away && !S.playing);
  });

  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', () => { hideGutter(); });

  // Keyboard
  document.addEventListener('keydown', e => {
    if (e.target.matches('input, textarea, select') || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'Escape') { if (anyOpen()) closeAll(); else if (!$('reader').hidden) showLibrary(); return; }
    if ($('reader').hidden || $('pasteDlg').open) return;
    if (e.key === ' ' || e.key === 'k') { e.preventDefault(); togglePlay(); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); jumpTo(S.segIdx + 1); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); jumpTo(S.segIdx - 1); }
    else if (e.key === ']' && S.chapter < S.content.chapters.length - 1) goChapter(S.chapter + 1);
    else if (e.key === '[' && S.chapter > 0) goChapter(S.chapter - 1);
    else if (e.key === 'b' || e.key === 'B') toggleMark();
    else if (e.key === 'c') openDrawer('tocDrawer');
  });

  // Model download progress
  let dlHide;
  speech.addEventListener('progress', e => {
    const { label, loaded, total } = e.detail;
    if (!total) return;
    $('dl').hidden = false;
    const pct = Math.min(100, loaded / total * 100);
    $('dlLabel').textContent = `Downloading ${label} · ${Math.round(loaded / 1e6)} of ${Math.round(total / 1e6)} MB (once only)`;
    $('dlFill').style.width = pct + '%';
    if (S.playing) setStatus(`Downloading voice ${Math.round(pct)}%`);
    clearTimeout(dlHide);
    dlHide = setTimeout(() => { $('dl').hidden = true; }, pct >= 100 ? 1200 : 15000);
  });
  speech.addEventListener('ready', e => {
    if (e.detail.engine === 'kokoro') toast('Natural voices ready.', false, 2500);
  });
  speech.addEventListener('buffering', e => {
    $('playBtn').classList.toggle('busy', e.detail);
    if (S.playing && !S.paused) setStatus(e.detail ? 'Preparing next sentence…' : 'Reading');
  });

  // Save position on leaving
  const flush = () => { if (S.book) savePos(); };
  window.addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', () => { if (document.hidden) flush(); });
}

// ================= Boot =================
async function boot() {
  if (location.protocol === 'file:') return;
  applyPrefs();
  bind();
  if ('speechSynthesis' in window) {
    const load = () => { setDeviceVoices(speechSynthesis.getVoices()); $('voiceCount').textContent = totalVoiceCount().toLocaleString(); if (!$('voiceDrawer').hidden) renderVoices(); updateVoiceUI(); };
    speechSynthesis.addEventListener?.('voiceschanged', load);
    load();
  }
  $('voiceCount').textContent = totalVoiceCount().toLocaleString();
  if (!store.cookies.enabled()) {
    const n = $('cookieNote');
    n.hidden = false;
    n.textContent = 'Cookies are blocked for this page, so your reading positions are being kept in local storage instead.';
  }
  const m = location.hash.match(/book=([\w]+)/);
  if (m && await store.getBook(m[1])) openBook(m[1]);
  else renderLibrary();
}
boot().catch(e => { console.error(e); toast('Something went wrong starting up: ' + e.message, true, 10000); });
