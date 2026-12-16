// Voice catalog. A voice is referred to by a "spec" string:
//   kokoro:af_heart                 Kokoro-82M neural voice (Apache 2.0)
//   piper:en_US-kristin-medium      Piper neural voice (open-licensed dataset)
//   piper:en_GB-vctk-medium#12      speaker 12 of a multi-speaker Piper model
//   device:<voiceURI>               a voice built into the browser / operating system

// Kokoro: grades come from the model authors' own voice ratings.
const K = (id, name, grade, top) => {
  const accent = id[0] === 'a' ? 'US' : 'UK';
  const gender = id[1] === 'f' ? 'Female' : 'Male';
  return { spec: 'kokoro:' + id, engine: 'kokoro', name, accent, gender, grade, top: !!top, license: 'Apache 2.0', size: 92 };
};
export const KOKORO = [
  K('af_heart', 'Heart', 'A', 1), K('af_bella', 'Bella', 'A-', 1), K('af_nicole', 'Nicole', 'B-', 1),
  K('bf_emma', 'Emma', 'B-', 1), K('am_fenrir', 'Fenrir', 'C+', 1), K('am_michael', 'Michael', 'C+', 1),
  K('am_puck', 'Puck', 'C+', 1), K('af_aoede', 'Aoede', 'C+'), K('af_kore', 'Kore', 'C+'), K('af_sarah', 'Sarah', 'C+'),
  K('bm_george', 'George', 'C', 1), K('bm_fable', 'Fable', 'C', 1), K('bf_isabella', 'Isabella', 'C'),
  K('af_alloy', 'Alloy', 'C'), K('af_nova', 'Nova', 'C'), K('af_sky', 'Sky', 'C-'), K('bm_lewis', 'Lewis', 'D+'),
  K('af_jessica', 'Jessica', 'D'), K('af_river', 'River', 'D'), K('am_echo', 'Echo', 'D'), K('am_eric', 'Eric', 'D'),
  K('am_liam', 'Liam', 'D'), K('am_onyx', 'Onyx', 'D'), K('bf_alice', 'Alice', 'D'), K('bf_lily', 'Lily', 'D'),
  K('bm_daniel', 'Daniel', 'D'), K('am_santa', 'Santa', 'D-'), K('am_adam', 'Adam', 'F+'),
];

// Piper: only voices whose training data is public domain, CC0, CC-BY(-SA), Apache or the CMU licence.
// (Voices trained on non-commercial or all-rights-reserved data are left out on purpose.)
const P = (key, name, accent, gender, license, size, extra = {}) =>
  ({ spec: 'piper:' + key, engine: 'piper', key, name, accent, gender, license, size, ...extra });
export const PIPER = [
  P('en_US-ljspeech-high', 'Linda', 'US', 'Female', 'Public domain', 114, { top: true, note: 'Trained on LibriVox readings' }),
  P('en_GB-cori-high', 'Cori', 'UK', 'Female', 'Public domain', 114, { top: true, note: 'Trained on LibriVox audiobooks' }),
  P('en_US-kristin-medium', 'Kristin', 'US', 'Female', 'Public domain', 63, { top: true, note: 'Trained on LibriVox audiobooks' }),
  P('en_US-norman-medium', 'Norman', 'US', 'Male', 'Public domain', 63, { top: true, note: 'Trained on LibriVox audiobooks' }),
  P('en_US-john-medium', 'John', 'US', 'Male', 'Public domain', 63, { top: true }),
  P('en_US-bryce-medium', 'Bryce', 'US', 'Male', 'Public domain', 63),
  P('en_US-joe-medium', 'Joe', 'US', 'Male', 'CC0', 63),
  P('en_US-kathleen-medium', 'Kathleen', 'US', 'Female', 'CC0', 63),
  P('en_US-mike-medium', 'Mike', 'US', 'Male', 'CC0', 63),
  P('en_US-reza_ibrahim-medium', 'Reza', 'US', 'Male', 'CC0', 63),
  P('en_US-sam-medium', 'Sam', 'US', 'Non-binary', 'Apache 2.0', 63),
  P('en_GB-alba-medium', 'Alba', 'Scottish', 'Female', 'CC BY 4.0', 63),
  P('en_GB-northern_english_male-medium', 'Northern English', 'UK', 'Male', 'CC BY-SA 4.0', 63),
  P('en_GB-southern_english_female-low', 'Southern English', 'UK', 'Female', 'CC BY-SA 4.0', 63),
];

// Multi-speaker Piper models: one download, many readers.
export const PIPER_MULTI = [
  { key: 'en_US-libritts_r-medium', name: 'LibriTTS-R readers', accent: 'US', speakers: 904, license: 'CC BY 4.0', size: 78,
    note: '904 LibriVox volunteer readers in one model.' },
  { key: 'en_GB-vctk-medium', name: 'VCTK readers', accent: 'UK & Irish', speakers: 109, license: 'CC BY 4.0', size: 76,
    note: '109 speakers with British and Irish accents.' },
  { key: 'en_GB-aru-medium', name: 'Liverpool readers', accent: 'UK', speakers: 12, license: 'CC BY 4.0', size: 76,
    note: '12 speakers recorded at the University of Liverpool.' },
  { key: 'en_US-arctic-medium', name: 'CMU Arctic readers', accent: 'Mixed', speakers: 7, license: 'CMU (free use)', size: 76,
    note: 'The 7 original CMU ARCTIC speakers.',
    named: [['awb', 0, 'Scottish male'], ['rms', 1, 'US male'], ['slt', 2, 'US female'], ['ksp', 3, 'Indian male'], ['clb', 4, 'US female'], ['bdl', 7, 'US male'], ['jmk', 8, 'Canadian male']] },
];

let deviceVoices = [];
export function setDeviceVoices(list) {
  const rank = v => (/natural|neural|premium|enhanced|online/i.test(v.name) ? 0 : 1) + (v.localService ? 0 : 0.5);
  deviceVoices = list.filter(v => /^en/i.test(v.lang)).sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
  if (!deviceVoices.length) deviceVoices = list.slice();
}
export const getDeviceVoices = () => deviceVoices.map(v => ({
  spec: 'device:' + v.voiceURI, engine: 'device', name: v.name.replace(/^(Microsoft|Google)\s+/, '').replace(/\s*-\s*English.*$/, ''),
  accent: v.lang, gender: '', license: 'Built into your device', top: /natural|neural|premium|enhanced/i.test(v.name), raw: v,
}));

export function parseSpec(spec) {
  const i = spec.indexOf(':');
  const engine = spec.slice(0, i), rest = spec.slice(i + 1);
  if (engine === 'piper') {
    const [key, sp] = rest.split('#');
    return { engine, key, speaker: sp == null ? 0 : +sp };
  }
  return { engine, id: rest };
}

export function describe(spec) {
  if (!spec) return { name: 'Choose a voice', engine: '' };
  const s = parseSpec(spec);
  if (s.engine === 'kokoro') return KOKORO.find(v => v.spec === spec) || { name: s.id, engine: 'kokoro' };
  if (s.engine === 'piper') {
    const single = PIPER.find(v => v.key === s.key);
    if (single) return single;
    const m = PIPER_MULTI.find(v => v.key === s.key);
    if (m) {
      const named = m.named?.find(n => n[1] === s.speaker);
      return { ...m, spec, engine: 'piper', name: named ? `${named[0].toUpperCase()} (${named[2]})` : `${m.name.replace(/ readers$/, '')} #${s.speaker + 1}`, gender: '' };
    }
    return { name: s.key, engine: 'piper' };
  }
  const d = getDeviceVoices().find(v => v.spec === spec);
  return d || { name: 'Device voice', engine: 'device' };
}

export const deviceVoiceFor = spec => deviceVoices.find(v => 'device:' + v.voiceURI === spec) || deviceVoices[0] || null;

// Distinct voices for characters in script-style books, matched to the narrator's engine.
export function castPool(narratorSpec) {
  const e = parseSpec(narratorSpec || 'kokoro:af_heart').engine;
  let pool;
  if (e === 'kokoro') pool = KOKORO.filter(v => v.top || v.grade.startsWith('C'));
  else if (e === 'piper') pool = PIPER;
  else return getDeviceVoices().map(v => v.spec).filter(s => s !== narratorSpec);
  // Alternate male and female voices so neighbouring characters sound clearly different.
  const m = pool.filter(v => v.gender === 'Male'), f = pool.filter(v => v.gender !== 'Male'), out = [];
  for (let i = 0; i < Math.max(m.length, f.length); i++) { if (m[i]) out.push(m[i]); if (f[i]) out.push(f[i]); }
  return out.map(v => v.spec).filter(s => s !== narratorSpec);
}

export const totalVoiceCount = () => KOKORO.length + PIPER.length + PIPER_MULTI.reduce((n, m) => n + m.speakers, 0) + deviceVoices.length;
