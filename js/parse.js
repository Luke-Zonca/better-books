// Turns .txt, .epub and pasted text into a book: { title, author, chapters:[{title, paras:[]}], cover? }

const JSZIP_URL = 'https://cdn.jsdelivr.net/npm/jszip@3.10.1/+esm';

const HEADING = /^(chapter|book|part|act|scene|letter|stave|section|prologue|epilogue|introduction|preface)\b[\s.:\-]*([0-9ivxlcdm]+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|[a-z]+)?\b/i;
const SPEAKER = /^([A-Z][A-Za-z .'\-]{0,24}):\s+(.+)$/s;

export function clean(s) {
  return s.replace(/[­​﻿]/g, '').replace(/[ \t ]+/g, ' ').trim();
}

// ---------- Plain text ----------
export function parseText(raw, filename = '') {
  let text = String(raw).replace(/\r\n?/g, '\n');
  let title = '', author = '';

  // Project Gutenberg header / footer
  const t = text.match(/^Title:\s*(.+)$/m); if (t) title = t[1].trim();
  const a = text.match(/^Author:\s*(.+)$/m); if (a) author = a[1].trim();
  const start = text.search(/\*\*\*\s*START OF (THE|THIS) PROJECT GUTENBERG[^\n]*\n/i);
  if (start >= 0) text = text.slice(text.indexOf('\n', start) + 1);
  const end = text.search(/\*\*\*\s*END OF (THE|THIS) PROJECT GUTENBERG/i);
  if (end >= 0) text = text.slice(0, end);

  // Paragraphs are separated by blank lines; hard-wrapped lines get joined.
  let blocks = text.split(/\n\s*\n+/).map(b => {
    const lines = b.split('\n').map(clean).filter(Boolean);
    // "CHAPTER I." with its title on the next line stays a two-part heading.
    if (lines.length > 1 && lines.length <= 3 && lines.every(l => l.length < 60) && isHeading(lines[0])) return lines.map(titleCase).join(' · ');
    return clean(lines.join(' '));
  }).filter(Boolean);
  // A file with no blank lines at all (one paragraph per line, like a script)
  if (blocks.length < 3) blocks = text.split('\n').map(clean).filter(Boolean);

  if (!title) title = prettyName(filename) || firstWords(blocks[0] || 'Untitled');
  return { title, author, chapters: chapterize(blocks) };
}

function isHeading(b) {
  if (b.length >= 80 || SPEAKER.test(b)) return false;
  if (HEADING.test(b) && b.split(/\s+/).length <= 10) return true;
  if (/^[IVXLC]+\.?$/.test(b)) return true;
  return b.length < 50 && b === b.toUpperCase() && /[A-Z]{3}/.test(b) && !/[.!?,;]$/.test(b);
}

function chapterize(blocks) {
  const chapters = [];
  let cur = { title: '', paras: [] };
  for (const b of blocks) {
    if (isHeading(b)) {
      if (cur.paras.length) { chapters.push(cur); cur = { title: titleCase(b), paras: [] }; }
      // "CHAPTER I." followed by "Down the Rabbit-Hole" merge into one title;
      // a run of headings with no text (a table of contents) keeps only the last.
      else if (cur.title && !/·/.test(cur.title) && HEADING.test(cur.title) && !HEADING.test(b)) cur.title += ' · ' + titleCase(b);
      else cur.title = titleCase(b);
    } else cur.paras.push(b);
  }
  if (cur.paras.length) chapters.push(cur);
  if (!chapters.length) return [{ title: 'Beginning', paras: blocks }];

  // Without real chapters, cut long texts into sections so each page stays readable.
  if (chapters.length === 1 && chapters[0].paras.length > 60) {
    const out = [], ps = chapters[0].paras;
    for (let i = 0; i < ps.length; i += 40) out.push({ title: `Part ${out.length + 1}`, paras: ps.slice(i, i + 40) });
    return out;
  }
  return chapters.map((c, i) => ({ ...c, title: c.title || (i === 0 ? 'Opening' : `Section ${i + 1}`) }));
}

// ---------- EPUB ----------
export async function parseEpub(file) {
  const { default: JSZip } = await import(JSZIP_URL);
  const zip = await JSZip.loadAsync(file);
  const read = p => { let f = zip.file(p); if (!f) { try { f = zip.file(decodeURIComponent(p)); } catch {} } return f ? f.async('string') : Promise.resolve(null); };
  const xml = s => new DOMParser().parseFromString(s, 'application/xml');

  const container = await read('META-INF/container.xml');
  if (!container) throw new Error('This EPUB is missing its container file.');
  const opfPath = xml(container).querySelector('rootfile')?.getAttribute('full-path');
  if (!opfPath) throw new Error('Could not find the EPUB package file.');
  const base = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/') + 1) : '';
  const resolve = href => normalizePath(base + href.split('#')[0]);
  const opf = xml(await read(opfPath));
  const all = tag => [...opf.getElementsByTagName('*')].filter(e => e.localName === tag);

  const title = all('title')[0]?.textContent.trim() || prettyName(file.name);
  const author = all('creator')[0]?.textContent.trim() || '';

  const manifest = {};
  for (const it of all('item')) {
    manifest[it.getAttribute('id')] = { href: it.getAttribute('href'), type: it.getAttribute('media-type') || '', props: it.getAttribute('properties') || '' };
  }

  // Cover image
  let cover = null;
  try {
    const coverId = all('meta').find(m => m.getAttribute('name') === 'cover')?.getAttribute('content');
    const item = Object.values(manifest).find(m => m.props.includes('cover-image')) || (coverId && manifest[coverId]);
    if (item && /^image\//.test(item.type)) {
      const f = zip.file(resolve(item.href));
      if (f) cover = new Blob([await f.async('uint8array')], { type: item.type });
    }
  } catch {}

  // Chapter titles from the table of contents (EPUB 3 nav or EPUB 2 NCX)
  const tocTitles = {};
  try {
    const nav = Object.values(manifest).find(m => m.props.split(/\s+/).includes('nav'));
    const ncx = Object.values(manifest).find(m => m.type === 'application/x-dtbncx+xml');
    if (nav) {
      const navBase = resolve(nav.href).replace(/[^/]*$/, '');
      const doc = new DOMParser().parseFromString(await read(resolve(nav.href)), 'text/html');
      doc.querySelectorAll('nav a[href]').forEach(a => {
        const p = normalizePath(navBase + a.getAttribute('href').split('#')[0]);
        if (!tocTitles[p]) tocTitles[p] = clean(a.textContent);
      });
    } else if (ncx) {
      const ncxBase = resolve(ncx.href).replace(/[^/]*$/, '');
      const doc = xml(await read(resolve(ncx.href)));
      [...doc.getElementsByTagName('navPoint')].forEach(np => {
        const src = np.getElementsByTagName('content')[0]?.getAttribute('src');
        const label = np.getElementsByTagName('text')[0]?.textContent;
        if (src && label) { const p = normalizePath(ncxBase + src.split('#')[0]); if (!tocTitles[p]) tocTitles[p] = clean(label); }
      });
    }
  } catch {}

  const chapters = [];
  for (const ref of all('itemref')) {
    const item = manifest[ref.getAttribute('idref')];
    if (!item || !/html|xml/.test(item.type)) continue;
    const path = resolve(item.href);
    const src = await read(path);
    if (!src) continue;
    const { heading, paras } = extractHtml(src);
    if (!paras.length) continue;
    const words = paras.join(' ').split(/\s+/).length;
    if (words < 25 && !tocTitles[path]) continue; // cover pages, blank pages
    chapters.push({ title: tocTitles[path] || heading || `Section ${chapters.length + 1}`, paras });
  }
  if (!chapters.length) throw new Error('No readable text was found in this EPUB.');
  return { title, author, chapters, cover };
}

function extractHtml(src) {
  let doc = new DOMParser().parseFromString(src, 'application/xhtml+xml');
  if (doc.querySelector('parsererror')) doc = new DOMParser().parseFromString(src, 'text/html');
  const body = doc.body || doc.getElementsByTagName('body')[0] || doc.documentElement;
  [...body.querySelectorAll('script, style, nav')].forEach(e => e.remove());
  const BLOCK = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'blockquote', 'pre', 'dd', 'dt', 'div', 'section', 'article', 'td']);
  let heading = '';
  const paras = [];
  const walk = el => {
    const name = el.localName;
    const hasBlockKids = [...el.children].some(k => BLOCK.has(k.localName));
    if (BLOCK.has(name) && !hasBlockKids) {
      const t = clean(el.textContent || '');
      if (!t) return;
      if (/^h[1-6]$/.test(name) && !heading && !paras.length) { heading = t; return; }
      paras.push(t);
      return;
    }
    for (const k of el.children) walk(k);
  };
  walk(body);
  if (!paras.length) {
    const t = (body.textContent || '').trim();
    if (t) paras.push(...t.split(/\n\s*\n/).map(clean).filter(Boolean));
  }
  return { heading, paras };
}

function normalizePath(p) {
  const out = [];
  for (const part of p.split('/')) {
    if (part === '..') out.pop();
    else if (part && part !== '.') out.push(part);
  }
  return out.join('/');
}

// ---------- helpers ----------
export function isScript(chapters) {
  let lines = 0, spoken = 0;
  for (const c of chapters) for (const p of c.paras) { lines++; if (SPEAKER.test(p)) spoken++; }
  return lines > 0 && spoken / lines >= 0.4;
}
export function splitSpeaker(p) {
  const m = p.match(SPEAKER);
  return m ? { who: m[1].trim().toUpperCase(), text: m[2] } : null;
}

function prettyName(name) {
  return name.replace(/\.[^.]+$/, '').replace(/^pg\d+(-images)?(-3)?$/i, '').replace(/[_-]+/g, ' ').trim();
}
function firstWords(s) { const w = s.split(/\s+/); return w.slice(0, 6).join(' ') + (w.length > 6 ? '…' : ''); }
function titleCase(s) {
  s = s.replace(/\.$/, '');
  if (s !== s.toUpperCase()) return s;
  return s.toLowerCase().replace(/\b([a-z])/g, (m, c) => c.toUpperCase())
    .replace(/\b[IVXLC]+\b/gi, r => /^[ivxlc]+$/i.test(r) && r.length <= 6 && !/^(Vic|Civil|Ill|Lil|Mix|Liv)$/i.test(r) ? r.toUpperCase() : r);
}

// Sentence segmentation for read-aloud and highlighting.
const segmenter = typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter('en', { granularity: 'sentence' }) : null;
export function sentences(text) {
  const parts = segmenter ? [...segmenter.segment(text)].map(s => s.segment) : (text.match(/[^.!?…]+[.!?…]+["'”’)\]]*\s*|[^.!?…]+$/g) || [text]);
  // Merge fragments too short to sound natural on their own ("Mr." "Oh!")
  const out = [];
  for (const p of parts) {
    if (out.length && (out[out.length - 1].trim().length < 18 || p.trim().length < 4)) out[out.length - 1] += p;
    else out.push(p);
  }
  // Split very long sentences at clause boundaries so neural voices stay fluent.
  return out.flatMap(s => splitLong(s, 300)).filter(s => s.trim());
}
function splitLong(s, max) {
  if (s.length <= max) return [s];
  const out = [];
  let rest = s;
  while (rest.length > max) {
    const win = rest.slice(0, max);
    let cut = Math.max(win.lastIndexOf('; '), win.lastIndexOf(': '), win.lastIndexOf(', '), win.lastIndexOf(' — '));
    if (cut < max * 0.4) cut = win.lastIndexOf(' ');
    if (cut <= 0) cut = max - 1;
    out.push(rest.slice(0, cut + 1));
    rest = rest.slice(cut + 1);
  }
  if (rest) out.push(rest);
  return out;
}
