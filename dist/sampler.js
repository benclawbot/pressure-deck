// The mic is opened only by start(). Neither recording nor playback uses a server.
const SECONDS = 4;
const cancelError = () => new DOMException('Recording cancelled.', 'AbortError');

function release(stream) {
  for (const track of stream?.getTracks() ?? []) track.stop();
}

function micError(error) {
  switch (error?.name) {
    case 'NotAllowedError':
    case 'SecurityError': return new Error('Microphone blocked. Allow the mic for this site in your browser settings and try again.');
    case 'NotFoundError': return new Error('No microphone found on this device.');
    case 'NotReadableError': return new Error('Microphone unavailable. Close other recording apps and try again.');
    default: return error instanceof Error ? error : new Error('Could not record this take. Try again.');
  }
}

async function unpack(parts, mimeType) {
  const blob = new Blob(parts, { type: mimeType || parts[0]?.type || '' });
  if (!blob.size) throw new Error('No sound captured. Record a longer take.');
  const Offline = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;
  const Live = globalThis.AudioContext || globalThis.webkitAudioContext;
  let ctx, buffer;
  try {
    ctx = Offline ? new Offline(1, 1, 44100) : new Live();
    const bytes = await blob.arrayBuffer();
    // WebKit versions with callback-only decoding also work.
    buffer = await new Promise((ok, fail) => {
      ctx.decodeAudioData(bytes, ok, fail)?.then(ok, fail);
    });
  } catch {
    throw new Error('Could not decode the recording. Try a longer take or another browser.');
  } finally {
    if (ctx?.close) await ctx.close().catch(() => {});
  }

  const rate = buffer.sampleRate;
  const mono = new Float32Array(Math.min(buffer.length, Math.floor(rate * SECONDS)));
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const src = buffer.getChannelData(ch);
    for (let i = 0; i < mono.length; i++) mono[i] += (Number.isFinite(src[i]) ? src[i] : 0) / buffer.numberOfChannels;
  }
  let peak = 0;
  for (let i = 0; i < mono.length; i++) peak = Math.max(peak, Math.abs(mono[i]));
  if (peak < 0.0005) throw new Error('The take was silent. Move closer to the microphone and try again.');

  // Keep breath and tails. Remove only sustained near-silence at either edge.
  const gate = Math.min(0.004, peak * 0.018);
  let first = 0, end = mono.length;
  while (first < end && Math.abs(mono[first]) < gate) first++;
  while (end > first && Math.abs(mono[end - 1]) < gate) end--;
  first = first > rate * 0.035 ? first - Math.round(rate * 0.008) : 0;
  end = Math.min(mono.length, end + Math.round(rate * 0.075));
  const pcm = mono.slice(first, end);
  const gain = Math.min(6, 0.85 / peak);
  for (let i = 0; i < pcm.length; i++) {
    pcm[i] *= gain * Math.min(1, i / (rate * 0.0008), (pcm.length - i - 1) / (rate * 0.005));
  }
  return { pcm, sampleRate: rate };
}

export class MicSampler {
  #take;
  get recording() { return this.#take?.recorder?.state === 'recording'; }
  get busy() { return !!this.#take; }

  async start(onEnded) {
    if (this.busy) throw new Error('Finish the current take first.');
    if (!globalThis.isSecureContext) throw new Error('Open this instrument over HTTPS to use the microphone.');
    if (!globalThis.navigator?.mediaDevices?.getUserMedia || !globalThis.MediaRecorder) {
      throw new Error('Microphone recording is not supported here. Open this page in Safari or Chrome.');
    }
    const take = this.#take = { onEnded, parts: [] };
    take.result = new Promise((resolve, reject) => Object.assign(take, { resolve, reject }));
    // Automatic stops report errors through onEnded even if nobody awaits stop().
    take.result.catch(() => {});
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: false, audio: { channelCount: { ideal: 1 }, echoCancellation: false, noiseSuppression: false, autoGainControl: false }
      });
      if (this.#take !== take || globalThis.document?.hidden) {
        release(stream);
        throw cancelError();
      }
      take.stream = stream;
      // Use the browser's native codec/container, including MP4 on Safari.
      const recorder = take.recorder = new MediaRecorder(stream);
      recorder.ondataavailable = event => { if (event.data?.size) take.parts.push(event.data); };
      recorder.onerror = event => this.#finish(take, null, micError(event.error));
      recorder.onstop = async () => {
        if (this.#take !== take || take.decoding) return;
        take.decoding = true;
        this.#release(take);
        try {
          this.#finish(take, await unpack(take.parts, recorder.mimeType));
        } catch (error) {
          this.#finish(take, null, error);
        }
      };
      take.autoStop = () => { if (this.#take === take) this.stop().catch(() => {}); };
      take.visibility = () => { if (globalThis.document?.hidden) take.autoStop(); };
      recorder.start();
      take.timer = setTimeout(take.autoStop, SECONDS * 1000);
      globalThis.document?.addEventListener('visibilitychange', take.visibility);
      globalThis.addEventListener?.('pagehide', take.autoStop);
      for (const track of stream.getAudioTracks()) track.addEventListener('ended', take.autoStop);
    } catch (error) {
      const reason = micError(error);
      this.#finish(take, null, reason, false);
      throw reason;
    }
  }

  stop() {
    const take = this.#take;
    if (!take?.recorder) return Promise.reject(new Error('No recording in progress.'));
    if (!take.stopping && !take.decoding) {
      take.stopping = true;
      take.timeout = setTimeout(() => this.#finish(take, null, new Error('Recording timed out. Try again.')), 10000);
      try {
        if (take.recorder.state !== 'inactive') take.recorder.stop();
      } catch (error) {
        this.#finish(take, null, micError(error));
      } finally {
        // Release hardware now, not when the data has decoded.
        this.#release(take);
      }
    }
    return take.result;
  }

  cancel() {
    if (this.#take) this.#finish(this.#take, null, cancelError(), false);
  }

  #release(take) {
    clearTimeout(take.timer);
    if (take.autoStop) {
      globalThis.document?.removeEventListener('visibilitychange', take.visibility);
      globalThis.removeEventListener?.('pagehide', take.autoStop);
      for (const track of take.stream?.getAudioTracks() ?? []) track.removeEventListener('ended', take.autoStop);
    }
    release(take.stream);
    take.stream = null;
  }

  #finish(take, sample, error = null, notify = true) {
    if (this.#take !== take) return;
    this.#take = null;
    clearTimeout(take.timeout);
    const rec = take.recorder;
    if (rec) {
      rec.onstop = rec.ondataavailable = rec.onerror = null;
      if (rec.state !== 'inactive') { try { rec.stop(); } catch {} }
    }
    this.#release(take);
    take.parts.length = 0;
    // Notify before an awaiting stop() caller resumes so UI state is coherent.
    if (notify && typeof take.onEnded === 'function') {
      Promise.resolve().then(() => take.onEnded(sample, error)).catch(err => console.error('Sample handler failed:', err));
    }
    if (error) take.reject(error);
    else take.resolve(sample);
  }
}

function valid(sample) {
  return sample?.pcm instanceof Float32Array && sample.pcm.length > 0 &&
    Number.isInteger(sample.sampleRate) && sample.sampleRate >= 8000 && sample.sampleRate <= 192000 &&
    sample.pcm.length <= sample.sampleRate * SECONDS && sample.pcm.every(n => Number.isFinite(n) && Math.abs(n) <= 1);
}

function sampleStore(mode, action) {
  return new Promise((resolve, reject) => {
    if (!globalThis.indexedDB) throw new Error('Local sample storage is unavailable.');
    const open = indexedDB.open('pressure-deck-samples', 1);
    let blocked = false;
    open.onupgradeneeded = () => open.result.createObjectStore('samples');
    open.onblocked = () => {
      blocked = true;
      reject(new Error('Close other Pressure Deck tabs to enable local sample storage.'));
    };
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      try {
        if (blocked) return;
        const txn = db.transaction('samples', mode);
        const request = action(txn.objectStore('samples'));
        txn.oncomplete = () => resolve(request.result);
        txn.onabort = () => reject(txn.error || new Error('Local sample storage failed.'));
      } catch (error) {
        reject(error);
      } finally {
        db.close();
      }
    };
  });
}

export async function saveSample(sample) {
  if (sample !== null && !valid(sample)) throw new Error('Invalid microphone sample.');
  const data = sample && { pcm: sample.pcm.slice(), sampleRate: sample.sampleRate };
  await sampleStore('readwrite', store => data ? store.put(data, 'mic') : store.delete('mic'));
}

export async function restoreSample() {
  const data = await sampleStore('readonly', store => store.get('mic'));
  if (data === undefined) return null;
  if (!valid(data)) throw new Error('The saved microphone sample could not be read.');
  return { pcm: data.pcm, sampleRate: data.sampleRate };
}
