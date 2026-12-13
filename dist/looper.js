// Six stereo pads. Captures and imports are device-local raw PCM, not URLs.
const COUNT = 6, RATE = 44100;
const MAX_FILE = 16 * 1024 * 1024;
const MAX_AUDIO = 9 * 1024 * 1024; // one 4-bar stereo print at 40 BPM fits
const empty = () => Array(COUNT).fill(null);
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));

function frameCount(bpm, bars, rate) {
  if (!Number.isFinite(bpm) || bpm < 40 || bpm > 300 || ![1, 2, 4].includes(bars) ||
      !Number.isInteger(rate) || rate < 8000 || rate > 192000) {
    throw new Error('Choose 1, 2 or 4 bars at 40–300 BPM.');
  }
  const frames = Math.round(240 / bpm * bars * rate);
  if (frames * 8 > MAX_AUDIO) throw new Error('Loop too large. Try a shorter take.');
  return frames;
}

function pad(pcm, right, sampleRate, bpm, bars) {
  return { pcm, ...(right && { right }), sampleRate, bpm, bars,
    muted: false, reverse: false, halfSpeed: false, level: 1, pan: 0 };
}

// Freeze the playing pattern, including the mic lane and FX, but never print
// the existing pads into the next layer. Engine provides a pre-rolled PCM WAV.
export async function captureLoop(engine, state, bars = 1) {
  const bpm = clamp(Number(state.bpm) || 137, 40, 300);
  bars = Number(bars);
  frameCount(bpm, bars, RATE);
  const wav = await engine.exportWav({ ...state, loops: [] }, bars);
  if (wav.size > MAX_AUDIO + 44) throw new Error('Recorded loop is too large.');
  const view = new DataView(await wav.arrayBuffer());
  // Decode Engine's fixed stereo PCM16 layout without resampling to hardware.
  if (view.byteLength < 44 || view.getUint32(0) !== 0x52494646 ||
      view.getUint32(8) !== 0x57415645 || view.getUint32(36) !== 0x64617461 ||
      view.getUint16(20, true) !== 1 || view.getUint16(22, true) !== 2 ||
      view.getUint16(34, true) !== 16) {
    throw new Error('Could not read the recorded loop.');
  }
  const sampleRate = view.getUint32(24, true);
  const frames = frameCount(bpm, bars, sampleRate);
  if (view.getUint32(40, true) !== frames * 4 || view.byteLength !== 44 + frames * 4) {
    throw new Error('Incomplete take. Freeze again.');
  }
  const pcm = new Float32Array(frames), right = new Float32Array(frames);
  let audible = false;
  for (let i = 0; i < frames; i++) {
    pcm[i] = view.getInt16(44 + i * 4, true) / 32768;
    right[i] = view.getInt16(46 + i * 4, true) / 32768;
    if (pcm[i] || right[i]) audible = true;
  }
  if (!audible) throw new Error('Silent loop. Add steps or unmute a track first.');
  return pad(pcm, right, sampleRate, bpm, bars);
}

// Reject long compressed recordings before allocating their decoded buffers.
// This temporary source is local, never played and always revoked.
async function checkDuration(file) {
  if (typeof Audio !== 'function' || !globalThis.URL?.createObjectURL) return;
  const el = new Audio(), url = URL.createObjectURL(file);
  let timer;
  try {
    await new Promise((resolve, reject) => {
      const fail = () => reject(new Error('Could not read the audio file. Try a short WAV.'));
      el.onloadedmetadata = () => {
        if (!Number.isFinite(el.duration) || el.duration <= 0) return fail();
        if (el.duration > 60) return reject(new Error('Select an audio clip of 60 seconds or less.'));
        resolve();
      };
      el.onerror = fail;
      el.preload = 'metadata';
      timer = setTimeout(fail, 8000);
      el.src = url;
    });
  } finally {
    clearTimeout(timer);
    el.onloadedmetadata = el.onerror = null;
    el.removeAttribute('src');
    URL.revokeObjectURL(url);
  }
}

export async function importLoop(file, bpm, bars = 1) {
  bpm = Number(bpm); bars = Number(bars);
  const frames = frameCount(bpm, bars, RATE);
  if (!(file instanceof Blob) || !file.size || file.size > MAX_FILE) {
    throw new Error('Choose a non-empty audio clip up to 16 MB.');
  }
  const Offline = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;
  if (!Offline) throw new Error('Audio import is not supported in this browser.');
  await checkDuration(file);
  let decoded;
  try {
    const ctx = new Offline(2, 1, RATE);
    const bytes = await file.arrayBuffer();
    decoded = await new Promise((ok, fail) => {
      ctx.decodeAudioData(bytes, ok, fail)?.then(ok, fail);
    });
  } catch {
    throw new Error('Could not decode the clip. Try a WAV or MP3 file.');
  }
  if (!decoded.length || decoded.length > 60 * RATE || decoded.numberOfChannels > 2 ||
      decoded.sampleRate !== RATE || decoded.numberOfChannels < 1) {
    throw new Error('Choose a mono or stereo clip of 60 seconds or less.');
  }
  // Keep leading silence as timing information. The exact requested bar extent
  // is zero-filled when the take is short, and trimmed when it runs long.
  let audible = false;
  function channel(index) {
    const src = decoded.getChannelData(index), out = new Float32Array(frames);
    for (let i = 0, end = Math.min(frames, src.length); i < end; i++) {
      if (!Number.isFinite(src[i])) throw new Error('Damaged audio file.');
      out[i] = clamp(src[i], -1, 1);
      if (out[i]) audible = true;
    }
    return out;
  }
  const pcm = channel(0), right = decoded.numberOfChannels === 2 ? channel(1) : null;
  if (!audible) throw new Error('No sound in the selected bars.');
  return pad(pcm, right, RATE, bpm, bars);
}

// Validate the audio on first use, not every time a mixer fader moves. Printed
// and imported channels are immutable: reverse and pan belong to playback.
const checked = new WeakSet();
function slot(data) {
  if (data == null) return null;
  const { pcm, right, sampleRate, bpm, bars = 1, muted, reverse, halfSpeed, level = 1, pan = 0 } = data;
  const frames = frameCount(bpm, bars, sampleRate);
  function valid(channel) {
    if (!(channel instanceof Float32Array) || channel.length !== frames ||
        channel.buffer.byteLength !== channel.byteLength) return false;
    if (checked.has(channel)) return true;
    for (let i = 0; i < frames; i++) {
      if (!Number.isFinite(channel[i]) || Math.abs(channel[i]) > 1) return false;
    }
    checked.add(channel);
    return true;
  }
  if (!valid(pcm) || (right != null && !valid(right))) throw new Error('Invalid loop audio.');
  return { ...pad(pcm, right, sampleRate, bpm, bars), muted: !!muted, reverse: !!reverse, halfSpeed: !!halfSpeed,
    level: Number.isFinite(level) ? clamp(level, 0, 1) : 1,
    pan: Number.isFinite(pan) ? clamp(pan, -1, 1) : 0 };
}

// A portable dry copy of this pad's original stereo print, independent of
// its playback direction, mixer settings and the current transport tempo.
export function loopWav(data) {
  const clip = slot(data);
  if (!clip) throw new Error('This pad is empty.');
  const { pcm, right = pcm, sampleRate } = clip;
  const bytes = pcm.length * 4, view = new DataView(new ArrayBuffer(44 + bytes));
  const u16 = (at, n) => view.setUint16(at, n, true);
  const u32 = (at, n) => view.setUint32(at, n, true);
  view.setUint32(0, 0x52494646); u32(4, 36 + bytes); view.setUint32(8, 0x57415645);
  view.setUint32(12, 0x666d7420); u32(16, 16); u16(20, 1); u16(22, 2);
  u32(24, sampleRate); u32(28, sampleRate * 4); u16(32, 4); u16(34, 16);
  view.setUint32(36, 0x64617461); u32(40, bytes);
  for (let i = 0; i < pcm.length; i++) {
    view.setInt16(44 + 4 * i, Math.min(32767, Math.round(32768 * pcm[i])), true);
    view.setInt16(46 + 4 * i, Math.min(32767, Math.round(32768 * right[i])), true);
  }
  return new Blob([view.buffer], { type: 'audio/wav' });
}

// Keep the existing database, store and key. Migration is non-destructive:
// load expands legacy three-pad racks in memory. Only an edit writes six.
function transact(mode, action) {
  return new Promise((resolve, reject) => {
    if (!globalThis.indexedDB) throw new Error('Local loop storage unavailable.');
    const open = indexedDB.open('pressure-deck-loops', 1);
    let blocked = false;
    open.onupgradeneeded = () => open.result.createObjectStore('rack');
    open.onerror = () => reject(open.error);
    open.onblocked = () => {
      blocked = true;
      reject(new Error('Close other Pressure Deck tabs to enable loop storage.'));
    };
    open.onsuccess = () => {
      const db = open.result;
      let tx;
      try {
        if (blocked) return;
        tx = db.transaction('rack', mode);
        const request = action(tx.objectStore('rack'));
        tx.oncomplete = () => resolve(Array.isArray(request) ? request.map(r => r.result) : request.result);
        tx.onabort = () => reject(tx.error?.name === 'QuotaExceededError'
          ? new Error('Device storage full. Export this pad to keep a copy.')
          : tx.error || new Error('Local loop storage failed.'));
      } catch (error) {
        tx?.abort();
        reject(error);
      } finally {
        db.close();
      }
    };
  });
}

let pending = Promise.resolve(), previous, revision;
const undo = empty();
function serial(fn) {
  const result = pending.then(fn);
  pending = result.catch(() => {});
  return result;
}
function controls({ muted, reverse, halfSpeed, pan, level }) {
  return { muted, reverse, halfSpeed, pan, level };
}
async function readRack() {
  const [rack, mixer] = await transact('readonly', store => [store.get('pads'), store.get('mixer')]);
  if (rack === undefined) { revision = undefined; return empty(); }
  if (!Array.isArray(rack) || ![3, COUNT].includes(rack.length)) throw new Error('Invalid saved loop rack.');
  const stamp = rack.find(Boolean)?.rackId;
  const settings = stamp && mixer?.rackId === stamp ? mixer.channels : null;
  const result = Array.from({ length: COUNT }, (_, i) => {
    const raw = rack[i];
    return slot(raw && settings?.[i] ? { ...raw, ...controls(settings[i]) } : raw);
  });
  revision = stamp;
  return result;
}
async function commit(next) {
  // A full rack may exceed 40 MB. Keep mixer gestures off the expensive PCM
  // write path. A revision ties the small optional overlay to its source audio.
  const changedAudio = !revision || next.some((clip, i) => {
    const before = previous[i];
    return clip?.pcm !== before?.pcm || clip?.right !== before?.right ||
      clip?.bpm !== before?.bpm || clip?.bars !== before?.bars || clip?.sampleRate !== before?.sampleRate;
  });
  if (changedAudio) {
    const rackId = next.some(Boolean) ? (globalThis.crypto?.randomUUID?.() || Date.now() + ':' + Math.random()) : null;
    await transact('readwrite', store => {
      const saved = rackId ? store.put(next.map(x => x && { ...x, rackId }), 'pads') : store.delete('pads');
      store.delete('mixer');
      return saved;
    });
    revision = rackId;
  } else {
    const mixer = { rackId: revision, channels: next.map(x => x && controls(x)) };
    await transact('readwrite', store => store.put(mixer, 'mixer'));
  }
  // One volatile undo per removed pad. The saved rack itself holds no deleted
  // mic audio. A failed transaction never invalidates the previous good copy.
  next.forEach((clip, i) => {
    if (clip) undo[i] = null;
    else if (previous[i]) undo[i] = previous[i];
  });
  previous = next;
}

export function loadLoops() {
  return serial(async () => {
    previous = await readRack();
    return previous.map(item => item && { ...item });
  });
}
export async function saveLoops(loops) {
  if (!Array.isArray(loops) || ![3, COUNT].includes(loops.length)) throw new Error('Expected six loop pads.');
  const next = Array.from(loops, slot); // freeze mixer flags before queuing
  return serial(async () => {
    previous ??= await readRack();
    if (next.length === 3) next.push(...previous.slice(3));
    await commit(next);
  });
}
export function loadLoopUndo() {
  return serial(() => undo.map((clip, i) => !!clip && !previous?.[i]));
}
export function undoLoopDelete(index) {
  return serial(async () => {
    if (!Number.isInteger(index) || !undo[index] || previous?.[index]) throw new Error('No deleted loop to restore.');
    const next = previous.slice();
    next[index] = undo[index];
    await commit(next);
    return next.map(item => item && { ...item });
  });
}
