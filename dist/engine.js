// PRESSURE DECK — one audio-clock sequencer for the live instrument and PCM bounce.
import { buildFX } from './fx.js';

const TAU = Math.PI * 2;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const unit = v => clamp(Number(v) || 0, 0, 1);
const tempo = state => clamp(Number(state.bpm) || 137, 40, 300);
function duration(state, step) {
  const raw = Number(state.swing) || 0;
  const shuffle = unit(raw > 1 ? raw / 100 : raw) * .36;
  return 15 / tempo(state) * (1 + (step % 2 ? -shuffle : shuffle));
}

// Build the kit just once per sample rate. All percussion is synthesized here; no
// network round trip, decode dependency or sample pack is needed to play a hit.
const kits = new Map();
function makeKit(ctx) {
  const sr = ctx.sampleRate;
  if (kits.has(sr)) return kits.get(sr);
  let seed = 0x738a513f;
  const noise = () => {
    seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
    return seed / 2147483648;
  };
  const lp = hz => {
    const k = 1 - Math.exp(-TAU * hz / sr);
    let y = 0;
    return x => (y += k * (x - y));
  };
  const sample = (seconds, fn, gain) => {
    const b = ctx.createBuffer(1, Math.ceil(sr * seconds), sr);
    const data = b.getChannelData(0);
    let peak = .001;
    for (let i = 0; i < data.length; i++) {
      const x = fn(i / sr) * Math.min(1, (data.length - 1 - i) / (sr * .012));
      data[i] = x; peak = Math.max(peak, Math.abs(x));
    }
    for (let i = 0; i < data.length; i++) data[i] *= gain / peak;
    return b;
  };

  // The pitch plunge and amplitude decay have different time constants. Keep
  // a little overdriven midrange so the kick still reads on phone speakers.
  const click = lp(3800);
  const kick = sample(.61, t => {
    const phase = TAU * (49*t + 3.1*(1-Math.exp(-t/.024)) + 1.24*(1-Math.exp(-t/.0028)));
    const body = Math.sin(phase) + .18*Math.sin(phase*2) * Math.exp(-t/.16);
    const beater = click(noise()) * .6 * Math.exp(-t/.006);
    return Math.tanh(body * 1.62 * Math.exp(-t/.155) + beater) *
      (1-Math.exp(-t/.00063)) * Math.exp(-t/.49);
  }, .73);

  // Three close reflections into a broader tail, with a scooped noise bed.
  const low = lp(630), mid = lp(1700), high = lp(5600);
  const clap = sample(.34, t => {
    const n = noise(), l = low(n), m = mid(n), h = high(n);
    const age = t < .010 ? t : t < .021 ? t-.010 : t < .034 ? t-.021 : t-.034;
    const burst = Math.exp(-age/.0055) * (1-Math.exp(-age/.00032));
    const tail = t < .034 ? 0 : .63*Math.exp(-age/.069) * (1-Math.exp(-age/.002));
    return Math.tanh((2.1*(m-l) + .9*(h-m)) * (burst+tail) * 2.6);
  }, .47);

  // An inharmonic bank of square waves excites the metal. Two high-pass stages
  // make an airy tick rather than a pitched cymbal note.
  function hat(open) {
    const frequencies = [403, 563, 725, 846, 1037, 1273];
    const metal = lp(4100), hp1 = lp(6200), hp2 = lp(5400), top = lp(14200);
    return sample(open ? .52 : .128, t => {
      let s = 0;
      for (const f of frequencies) s += (t*f)%1 < .5 ? 1 : -1;
      const raw = (.22 * (s - metal(s))) + noise() * .78;
      const x = top(raw - hp1(raw));
      const env = Math.exp(-t/(open ? .132 : .023)) * .8 + .52*Math.exp(-t/.007);
      return (x - hp2(x)) * env * (1-Math.exp(-t/.00075));
    }, open ? .50 : .55);
  }
  const stick = lp(5400);
  const tom = sample(.33, t => {
    const phase = TAU * (98*t + 1.8*(1-Math.exp(-t/.023)));
    const head = Math.sin(phase) + .22*Math.sin(phase*1.58)*Math.exp(-t/.067);
    const rim = (.4*Math.sin(TAU*t*1048) + .75*stick(noise())) * Math.exp(-t/.009);
    return Math.tanh(1.65 * head + rim) * Math.exp(-t/.084) * (1-Math.exp(-t/.00072));
  }, .49);

  const curve = new Float32Array(2049);
  for (let i=0; i<curve.length; i++) curve[i] = Math.tanh((i/1024-1)*1.77);
  const kit = { drums: [kick, clap, hat(false), hat(true), tom], curve };
  kits.set(sr, kit);
  return kit;
}

function instrument(ctx, destination) {
  const kit = makeKit(ctx);
  const fx = buildFX(ctx, destination);
  const voices = [];
  const loops = [];
  let previousNote = null;
  let lastSettings = null;
  let take = null;
  function effects(settings, bpm, now) {
    const snapshot = {...settings, bpm};
    if (lastSettings && Object.keys(snapshot).length === Object.keys(lastSettings).length &&
        Object.keys(snapshot).every(k => lastSettings[k] === snapshot[k])) return;
    lastSettings = snapshot;
    fx.set(settings || {}, bpm, now);
  }
  function choke(id, when) {
    const old = voices[id];
    if (old && when < old.end && (id < 7 || id >= 16 || old.end-when > .003)) {
      old.node.gain.setValueAtTime(old.volume, when);
      old.node.gain.linearRampToValueAtTime(0, when+.004);
      old.source.stop(when+.005);
    }
    voices[id] = null;
  }
  function hit(id, at, amplitude, buffer, rate = 1, pad = false) {
    // Finger drumming has its own choke group: don't cut a queued grid hit.
    const key = pad ? id + 16 : id;
    choke(key, at);
    const source = ctx.createBufferSource(), node = ctx.createGain();
    source.buffer = buffer;
    source.playbackRate.value = rate;
    node.gain.value = amplitude;
    const span = buffer.duration / rate;
    if (id >= 6) {
      node.gain.setValueAtTime(0,at);
      node.gain.linearRampToValueAtTime(amplitude,at+Math.min(.002,span*.2));
      if (id >= 7) {
        node.gain.setValueAtTime(amplitude,at+Math.max(span*.8,span-.003));
        node.gain.linearRampToValueAtTime(0,at+span);
      }
    }
    // Captures already contain the room, echoes and compressor look-ahead.
    // The protected loop return keeps those prints in phase with the kit.
    source.connect(node);
    node.connect(id >= 7 && fx.loopInput ? fx.loopInput : fx.input);
    source.start(at);
    voices[key] = { source, node, volume: amplitude, end: at + span };
  }
  function mic(clip, at, amplitude, pad=false) {
    const { pcm, sampleRate } = clip;
    if (!pcm?.length || !Number.isFinite(sampleRate) || sampleRate < 8000 || sampleRate > 192000) return;
    if (!take || take.pcm !== pcm || take.sampleRate !== sampleRate) {
      const buffer = ctx.createBuffer(1, pcm.length, sampleRate);
      buffer.getChannelData(0).set(pcm);
      take = { pcm, sampleRate, buffer };
    }
    hit(6, at, amplitude * .67, take.buffer, 1, pad);
  }
  // Printed loops are bar-length clips. Never free-run them: a rounding error
  // of even a single sample per bar would otherwise accumulate against the kit.
  function playLoops(state, step, at) {
    for (let i=0; i<3; i++) {
      const slot = state.loops?.[i];
      const id = 7+i;
      if (!slot?.pcm?.length || !Number.isFinite(slot.sampleRate) ||
          slot.sampleRate < 8000 || slot.sampleRate > 192000) {
        if (loops[i]) { choke(id, at); loops[i]=null; }
        continue;
      }
      const { pcm, right, sampleRate } = slot;
      const old = loops[i];
      if (old && (old.pcm !== pcm || old.right !== right || old.sampleRate !== sampleRate)) {
        choke(id, at); loops[i]=null;
      }
      if (slot.muted) { choke(id, at); continue; }
      if (step) continue;
      if (!loops[i]) {
        const stereo = right?.length === pcm.length;
        const buffer = ctx.createBuffer(stereo ? 2 : 1, pcm.length, sampleRate);
        buffer.getChannelData(0).set(pcm);
        if (stereo) buffer.getChannelData(1).set(right);
        loops[i] = { pcm, right, sampleRate, buffer };
      }
      const rate = tempo(state) / clamp(Number(slot.bpm) || tempo(state), 40, 300);
      hit(id, at, .61 * unit(slot.level ?? 1), loops[i].buffer, rate);
    }
  }
  function acid(state, step, at, duration, amplitude, accent, kick, pad=false) {
    const midi = clamp(Number(state.notes?.[step]) || 43, 12, 96);
    const hz = 440 * Math.pow(2, (midi - 69)/12);
    const sliding = !pad && state.slides?.[step] && previousNote !== null;
    const next = (step+1)%16;
    const tied = !pad && state.slides?.[next] && state.tracks[5].steps[next];
    const gate = duration * (tied ? 1 : accent ? .92 : .77);
    const osc = ctx.createOscillator(), lp = ctx.createBiquadFilter();
    const grit = ctx.createWaveShaper(), vca = ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(sliding ? previousNote : hz, at);
    if (sliding) osc.frequency.exponentialRampToValueAtTime(hz, at + duration*.6);
    if (!pad) previousNote = hz;
    lp.type = 'lowpass';
    lp.Q.value = accent ? 13 : 10;
    const base = Math.min(1900, hz*2.1 + 125);
    const peak = Math.min(6900, base * (accent ? 10.2 : sliding ? 4 : 6.9));
    lp.frequency.setValueAtTime(base, at);
    lp.frequency.exponentialRampToValueAtTime(peak, at+.004);
    lp.frequency.exponentialRampToValueAtTime(base, at+gate);
    grit.curve = kit.curve;
    const volume = amplitude * .40;
    vca.gain.setValueAtTime(0, at);
    // Briefly duck under the kick transient rather than drowning it in bass.
    vca.gain.linearRampToValueAtTime(volume * (kick ? .35 : 1), at+.004);
    if (kick) vca.gain.linearRampToValueAtTime(volume, at + Math.min(.054, gate*.65));
    vca.gain.linearRampToValueAtTime(volume * (tied ? .94 : .65), at+gate);
    vca.gain.linearRampToValueAtTime(0, at+gate+(tied ? .006 : .025));
    osc.connect(lp); lp.connect(grit); grit.connect(vca); vca.connect(fx.input);
    osc.start(at); osc.stop(at+gate+.027);
  }
  function trigger(i, state, step, at, length, amplitude, accent, kick, pad=false) {
    if (i<5) {
      if (i===2) choke(pad ? 19 : 3, at);
      // Repeatable minute hat inflections, and a tuned tom on offbeats.
      const rate = i===4 ? [1,1.4983,1.1892,1][step%4] :
        i===2 || i===3 ? [1,.983,1.018,1.034,.991,1.016,.975,1.043][step%8] : 1;
      hit(i, at, amplitude, kit.drums[i], rate, pad);
    } else if (i===5) acid(state, step, at, length, amplitude, accent, kick, pad);
    else if (state.sample) mic(state.sample, at, amplitude, pad);
  }
  function audition(index, state) {
    const step = clamp(Math.trunc(state.selectedStep ?? state.step) || 0, 0, 15);
    const amplitude = unit(state.tracks[index]?.level ?? 1) * 1.08;
    trigger(index, state, step, ctx.currentTime+.002, duration(state, step), amplitude, true, false, true);
  }
  function sequence(state, step, at, length) {
    effects(state.fx, tempo(state), at);
    playLoops(state, step, at);
    let kick = false;
    for (let i = 0; i < 7; i++) {
      const t = state.tracks[i];
      if (i===6 && (!state.sample || take && take.pcm !== state.sample.pcm)) {
        choke(6, at); take=null;
      }
      const value = t?.steps[step] || 0;
      const amplitude = !t || t.muted || !value ? 0 : unit(t.level ?? 1) * (value===2 ? 1.18 : .88);
      if (!amplitude) {
        if (i===5) previousNote = null;
        else if (!t || t.muted || t.level===0) choke(i, at);
        continue;
      }
      if (i===0) kick = true;
      trigger(i, state, step, at, length, amplitude, value===2, kick);
    }
  }
  return { fx, effects, sequence, audition };
}

// Slice whole bars after pre-roll, preserving the previous loop's cymbals,
// delay repeats and room tail. No normalization: the mix matches playback.
function pcmWav(audio, start, count) {
  const buffer = new ArrayBuffer(44 + count*4);
  const data = new DataView(buffer);
  const str = (pos, s) => { for (let i=0; i<s.length; i++) data.setUint8(pos+i, s.charCodeAt(i)); };
  const u16 = (pos, x) => data.setUint16(pos, x, true);
  const u32 = (pos, x) => data.setUint32(pos, x, true);
  str(0, 'RIFF'); u32(4, 36+count*4); str(8, 'WAVE'); str(12, 'fmt ');
  u32(16, 16); u16(20, 1); u16(22, 2); u32(24, audio.sampleRate);
  u32(28, audio.sampleRate*4); u16(32, 4); u16(34, 16);
  str(36, 'data'); u32(40, count*4);
  const l = audio.getChannelData(0), r = audio.getChannelData(1);
  for (let i=0; i<count; i++) {
    data.setInt16(44+i*4, Math.round(32767 * clamp(l[start+i], -1, 1)), true);
    data.setInt16(46+i*4, Math.round(32767 * clamp(r[start+i], -1, 1)), true);
  }
  return new Blob([buffer], {type:'audio/wav'});
}

export class Engine {
  constructor(onStep = () => {}) {
    this.onStep = onStep;
    this.ctx = this.analyser = this.run = null;
    this.version = 0;
  }

  async context() {
    const Realtime = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!Realtime) throw new Error('Web Audio is not supported in this browser.');
    if (!this.ctx || this.ctx.state === 'closed') {
      this.ctx = new Realtime({latencyHint:'interactive'});
      this.master = this.ctx.createGain();
      this.master.connect(this.ctx.destination);
    }
    const ctx = this.ctx;
    // Resume during the actual tap, before any async work on iOS or Android.
    if (ctx.state !== 'running') await ctx.resume();
    return ctx;
  }

  openRack(ctx) {
    if (this.run) return this.run;
    const output = ctx.createGain();
    const rack = instrument(ctx, output);
    output.connect(this.master);
    const run = this.run = { rack, output, pending:new Set(), bpm:137 };
    this.analyser = rack.fx.analyser;
    return run;
  }

  async audition(index, state) {
    if (!Number.isInteger(index) || index < 0 || index > 6 || (index===6 && !state.sample?.pcm?.length)) return false;
    const version = this.version;
    const ctx = await this.context();
    if (version !== this.version) return false;
    const run = this.openRack(ctx);
    run.bpm = tempo(state);
    run.rack.effects(state.fx, run.bpm, ctx.currentTime);
    run.rack.audition(index, state);
    return true;
  }

  async play(getState) {
    this.stop();
    const version = this.version;
    const ctx = await this.context();
    if (version !== this.version) return;
    const run = this.openRack(ctx), {rack} = run;
    let index = 0, at = ctx.currentTime+.032;
    const marker = (step, time) => {
      const tick = () => {
        run.pending.delete(timer);
        if (this.run !== run) return;
        const remaining = time - ctx.currentTime;
        if (remaining > .004) {
          timer = setTimeout(tick, Math.max(8, remaining*1000));
          run.pending.add(timer);
        } else this.onStep(step);
      };
      let timer = setTimeout(tick, Math.max(0, (time-ctx.currentTime)*1000));
      run.pending.add(timer);
    };
    const schedule = () => {
      if (this.run !== run || ctx.state !== 'running') return;
      const now = ctx.currentTime;
      // Don't fire a backlog of missed hits after a background tab wakes up.
      if (at < now) at = now + .008;
      while (at < now + .09) {
        const state = getState(index);
        run.bpm = tempo(state);
        const length = duration(state, index);
        rack.sequence(state, index, at, length);
        marker(index, at);
        at += length;
        index = (index+1)%16;
      }
    };
    try {
      schedule();
      run.timer = setInterval(schedule, 22);
    } catch (e) { this.stop(); throw e; }
  }

  setFX(settings) {
    if (this.run) this.run.rack.effects(settings, this.run.bpm, this.ctx.currentTime);
  }

  stop() {
    this.version++;
    const run = this.run;
    if (!run) return;
    this.run = this.analyser = null;
    clearInterval(run.timer);
    for (const id of run.pending) clearTimeout(id);
    const now = this.ctx.currentTime;
    run.output.gain.setValueAtTime(1, now);
    run.output.gain.linearRampToValueAtTime(0, now+.012);
    setTimeout(() => {
      run.output.disconnect();
      run.rack.fx.dispose?.();
    }, 32);
  }

  async exportWav(state, bars=4) {
    const Offline = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;
    if (!Offline) throw new Error('Audio export is not supported in this browser.');
    bars = clamp(Math.round(Number(bars)) || 4, 1, 16);
    const sr = 44100, bar = 240 / tempo(state);
    const start = Math.round(2 * bar * sr), size = Math.round(bars * bar * sr);
    const ctx = new Offline(2, start + size, sr);
    const rack = instrument(ctx, ctx.destination);
    try {
      let at = 0;
      for (let i=0; i<(bars+2)*16; i++) {
        const step = i%16, length = duration(state, step);
        rack.sequence(state, step, at, length);
        at += length;
      }
      return pcmWav(await ctx.startRendering(), start, size);
    } finally { rack.fx.dispose?.(); }
  }
}
