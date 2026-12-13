// A freeze is a print of the current deck, including its mic lane and FX.
// Exclude the pad bus so layering a second bar never doubles the first.
export async function captureLoop(engine, state) {
  const bpm = Math.min(300, Math.max(40, Number(state.bpm) || 137));
  const wav = await engine.exportWav({ ...state, loops: [] }, 1);
  // Read Engine's own stereo PCM16 format at its original rate. decodeAudioData
  // could resample it to the device rate and shift the end of the bar.
  const view = new DataView(await wav.arrayBuffer());
  if (view.byteLength < 44 || view.getUint32(0) !== 0x52494646 ||
      view.getUint32(8) !== 0x57415645 || view.getUint32(36) !== 0x64617461 ||
      view.getUint16(20, true) !== 1 || view.getUint16(22, true) !== 2 ||
      view.getUint16(34, true) !== 16) {
    throw new Error('Could not read the recorded bar.');
  }
  const sampleRate = view.getUint32(24, true);
  const frames = view.getUint32(40, true) / 4;
  if (sampleRate < 8000 || sampleRate > 192000 ||
      frames !== Math.round(240 / bpm * sampleRate) || view.byteLength !== 44 + frames * 4) {
    throw new Error('Incomplete bar. Freeze again.');
  }
  const pcm = new Float32Array(frames), right = new Float32Array(frames);
  let audible = false;
  for (let i = 0; i < frames; i++) {
    pcm[i] = view.getInt16(44 + i * 4, true) / 32768;
    right[i] = view.getInt16(46 + i * 4, true) / 32768;
    if (pcm[i] || right[i]) audible = true;
  }
  if (!audible) throw new Error('Silent bar. Add steps or unmute a track first.');
  return { pcm, right, sampleRate, bpm, muted: false };
}

function slot(data) {
  if (data == null) return null;
  const { pcm, right, sampleRate, bpm, muted } = data;
  if (!Number.isFinite(bpm) || bpm < 40 || bpm > 300 ||
      !Number.isInteger(sampleRate) || sampleRate < 8000 || sampleRate > 192000) {
    throw new Error('Invalid loop timing.');
  }
  const frames = Math.round(240 / bpm * sampleRate);
  const valid = channel => channel instanceof Float32Array && channel.length === frames &&
    channel.every(n => Number.isFinite(n) && Math.abs(n) <= 1);
  if (!valid(pcm) || (right != null && !valid(right))) throw new Error('Invalid loop audio.');
  return { pcm, ...(right && { right }), sampleRate, bpm, muted: !!muted };
}

// One transaction per rack. Serialize reads and writes, including the initial
// open, so a quick mute / clear can never be overwritten by an older save.
let pending = Promise.resolve();
function localRack(mode, action) {
  const operation = pending.then(() => new Promise((resolve, reject) => {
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
      try {
        if (blocked) return;
        const tx = db.transaction('rack', mode);
        const request = action(tx.objectStore('rack'));
        tx.oncomplete = () => resolve(request.result);
        tx.onabort = () => reject(tx.error || new Error('Local loop storage failed.'));
      } catch (error) {
        reject(error);
      } finally {
        db.close();
      }
    };
  }));
  pending = operation.catch(() => {});
  return operation;
}

export async function saveLoops(loops) {
  if (!Array.isArray(loops) || loops.length !== 3) throw new Error('Expected three loop pads.');
  // Snapshot flags now; PCM arrays are immutable after capture.
  const rack = Array.from(loops, slot);
  await localRack('readwrite', store => rack.some(Boolean) ? store.put(rack, 'pads') : store.delete('pads'));
}

export async function loadLoops() {
  const rack = await localRack('readonly', store => store.get('pads'));
  if (rack === undefined) return [null, null, null];
  if (!Array.isArray(rack) || rack.length !== 3) throw new Error('Invalid saved loop rack.');
  return Array.from(rack, slot);
}
