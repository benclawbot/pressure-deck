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

// Keep an unbroken native path even if loading or running an AudioWorklet is
// denied. Reuse the registration, never an old transport's sample history.
const guards = new WeakMap();
function loadGuard(ctx) {
  try {
    if (!ctx.audioWorklet || !globalThis.AudioWorkletNode) return null;
    let ready = guards.get(ctx);
    if (!ready) {
      ready = ctx.audioWorklet.addModule(new URL('./transport-guard.js', import.meta.url))
        .then(() => true, () => { guards.delete(ctx); return false; });
      guards.set(ctx, ready);
    }
    return ready;
  } catch { return null; } // e.g. WebView policy rejecting module loads synchronously
}

function safetyLane(ctx, grid, input, ready) {
  let node, coverage, revision, start, period, token = 0, shape, clip;
  let closed = false;
  function release() {
    if (!node) return;
    const dead = node;
    node = null;
    dead.onprocessorerror = null;
    dead.port.postMessage('stop');
    dead.port.close();
    dead.disconnect();
    try { grid.disconnect(dead); } catch {} // construction may have failed before connect
  }
  // Never hold up a first hit for a module request or a failed network.
  ready.then(ok => {
    if (!ok || closed) return;
    try {
      node = new AudioWorkletNode(ctx, 'pressure-transport-guard', {
        numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1],
        channelCount: 1, channelCountMode: 'explicit'
      });
      coverage = node.parameters.get('coverage');
      revision = node.parameters.get('revision');
      node.onprocessorerror = release;
      grid.connect(node);
      node.connect(input);
    } catch { release(); } // restricted browser: native lookahead still runs
  });
  return {
    mark(state, at, length) {
      if (!node) return;
      const bar = 240 / tempo(state);
      // This is intentionally independent of live FX. Knob sweeps act on the
      // same sequenced input even during a bridge. Keep PCM out of messages.
      const stamp = [state.swing, state.notes, state.slides,
        ...state.tracks.map(t => t.muted || t.level === 0 ? '-' : t.steps.join(''))
      ].join('|');
      if (period !== bar || stamp !== shape || clip !== state.sample?.pcm) {
        shape = stamp; clip = state.sample?.pcm; period = bar; start = at;
        revision.setValueAtTime(++token, at);
      }
      coverage.setValueAtTime(bar * ctx.sampleRate, at);
      coverage.setValueAtTime(0, at + length);
    },
    armed(at) { return !!node && at - start >= period - 1 / ctx.sampleRate; },
    close() { closed = true; release(); }
  };
}

function instrument(ctx, destination, ready = null) {
  const kit = makeKit(ctx);
  const fx = buildFX(ctx, destination);
  const grid = ready ? ctx.createGain() : fx.input;
  if (ready) grid.connect(fx.input);
  const guard = ready ? safetyLane(ctx, grid, fx.input, ready) : null;
  const voices = [];
  const loops = Array(6).fill(null);
  let barNumber = -1;
  let gridPitch = null, keyPitch = null;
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
    if (old && when < old.end) {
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
    }
    source.connect(node);
    node.connect(pad ? fx.input : grid);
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
  // A pad has its own launch downbeat. A two-bar clip armed midway through
  // bar 3 plays 1/2 on transport bars 4/5, independently of the other pads.
  function fadePad(pad, at) {
    const voice = pad?.voice;
    if (!voice) return;
    voice.gate.gain.setValueAtTime(1, at);
    voice.gate.gain.linearRampToValueAtTime(0, at+.003);
    voice.source.stop(at+.004);
    pad.voice = null;
  }

  function launch(pad, slot, at, bpm) {
    if (!pad.buffer || pad.reverse !== !!slot.reverse) {
      const { pcm, right, sampleRate } = pad;
      const stereo = right?.length === pcm.length;
      const buffer = ctx.createBuffer(stereo ? 2 : 1, pcm.length, sampleRate);
      for (let ch=0; ch<buffer.numberOfChannels; ch++) {
        const data = buffer.getChannelData(ch);
        data.set(ch ? right : pcm);
        if (slot.reverse) data.reverse(); // never mutate original takes or an undo copy
      }
      pad.buffer = buffer;
      pad.reverse = !!slot.reverse;
    }
    const bars = [1,2,4].includes(slot.bars) ? slot.bars : 1;
    const span = bars * (slot.halfSpeed ? 2 : 1);
    const source = ctx.createBufferSource(), amp = ctx.createGain(), gate = ctx.createGain();
    const panner = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
    source.buffer = pad.buffer;
    // Use measured frames instead of nominal clip BPM to cancel rounding in
    // imported files. The ratio follows the deck and is exact at every restart.
    const factor = pad.buffer.duration / (240 * span);
    source.playbackRate.value = bpm * factor;
    source.loop = true;
    const level = .61 * unit(slot.level ?? 1);
    const pan = clamp(Number(slot.pan) || 0, -1, 1);
    amp.gain.value = level;
    if (panner) panner.pan.value = pan;
    gate.gain.setValueAtTime(0, at);
    gate.gain.linearRampToValueAtTime(1, at+.003);
    source.connect(amp);
    if (panner) amp.connect(panner).connect(gate);
    else amp.connect(gate);
    // Already printed clips bypass a second compressor's look-ahead and FX.
    gate.connect(fx.loopInput || fx.input);
    source.start(at);
    pad.voice = { source, amp, gate, panner, level, pan, bpm, factor, bars,
      halfSpeed:!!slot.halfSpeed, nextBar:barNumber+span };
  }

  function playLoops(state, step, at) {
    if (step===0) barNumber++;
    const bpm = tempo(state);
    for (let i=0; i<loops.length; i++) {
      const slot = state.loops?.[i];
      let pad = loops[i];
      if (!slot?.pcm?.length || !Number.isFinite(slot.sampleRate) ||
          slot.sampleRate < 8000 || slot.sampleRate > 192000) {
        if (pad) { fadePad(pad, at); loops[i]=null; }
        continue;
      }
      const { pcm, right, sampleRate } = slot;
      if (!pad || pad.pcm !== pcm || pad.right !== right || pad.sampleRate !== sampleRate) {
        fadePad(pad, at);
        pad = loops[i] = { pcm, right, sampleRate };
      }
      if (slot.muted) { fadePad(pad, at); continue; }
      const v = pad.voice;
      if (step===0 && (!v || barNumber>=v.nextBar || pad.reverse!==!!slot.reverse ||
          v.halfSpeed!==!!slot.halfSpeed || v.bars!==(slot.bars || 1))) {
        fadePad(pad, at);
        launch(pad, slot, at, bpm);
        continue;
      }
      if (!v) continue; // armed for the next downbeat
      const level = .61 * unit(slot.level ?? 1);
      const pan = clamp(Number(slot.pan) || 0,-1,1);
      if (v.bpm!==bpm) {
        v.source.playbackRate.setValueAtTime(bpm * v.factor, at);
        v.bpm=bpm;
      }
      if (v.level!==level) {
        v.amp.gain.setTargetAtTime(level, at, .008);
        v.level=level;
      }
      if (v.pan!==pan && v.panner) {
        v.panner.pan.setTargetAtTime(pan, at, .008);
        v.pan=pan;
      }
    }
  }
  function dispose() {
    // Looping source nodes must be stopped, not merely disconnected.
    for (const pad of loops) {
      if (pad?.voice) {
        pad.voice.source.stop();
        pad.voice.gate.disconnect();
      }
    }
    loops.fill(null);
    guard?.close();
    if (ready) grid.disconnect();
    fx.dispose?.();
  }

  function acid(state, step, at, duration, amplitude, accent, kick, pad=false) {
    const bus = pad ? fx.input : grid;
    const s = state.synth;
    const midi = clamp(Number(state.notes?.[step]) || 43, 12, 96);
    const hz = 440 * Math.pow(2, (midi - 69)/12);
    const sliding = !pad && state.slides?.[step] && previousNote !== null;
    const next = (step+1)%16;
    const tied = !pad && state.slides?.[next] && state.tracks[5].steps[next];
    const attack = .0016 + .375 * unit(s?.attack ?? .08)**2;
    const decay = .008 + .46 * unit(s?.decay ?? .42)**2;
    const sustain = unit(s?.sustain ?? .65);
    const release = tied ? .006 : .004 + 1.44 * unit(s?.release ?? .12)**2;
    const gate = pad && s ? Math.max(.24, attack + decay + .12) : duration * (tied ? 1 : accent ? .92 : .77);
    const osc = ctx.createOscillator(), lp = ctx.createBiquadFilter();
    const grit = ctx.createWaveShaper(), vca = ctx.createGain();
    osc.type = ['square','sine','triangle'].includes(s?.wave) ? s.wave : 'sawtooth';

    // Keyboard and grid have independent pitch histories. A played chord or
    // audition must not change a pending bass slide in the pattern.
    const prior = pad ? keyPitch : gridPitch;
    const glide = unit(s?.glide);
    const from = sliding ? previousNote : glide && prior && at-prior.at < 1.2 ? prior.hz : hz;
    const sweep = Math.max(sliding ? duration*.6 : 0, .32 * glide**2);
    osc.frequency.setValueAtTime(from, at);
    if (sweep && from!==hz) osc.frequency.exponentialRampToValueAtTime(hz, at+sweep);
    if (pad) keyPitch = { hz, at };
    else { previousNote = hz; gridPitch = { hz, at }; }

    lp.type = 'lowpass';
    lp.Q.value = -3 + 20 * unit(s?.resonance ?? .65) + (accent ? 3 : 0);
    const max = Math.min(ctx.sampleRate * .43, s ? 16400 : 6900);
    const base = clamp(Math.min(1900, hz*2.1 + 125) * 2**((unit(s?.cutoff ?? .5)-.5)*6), 45, max);
    const ratio = (accent ? 10.2 : sliding ? 4 : 6.9) ** (unit(s?.env ?? .72)/.72);
    const peak = Math.min(max, base * ratio);
    const rise = s ? Math.min(gate*.75, attack) : .004;
    lp.frequency.setValueAtTime(base, at);
    lp.frequency.exponentialRampToValueAtTime(peak, at+rise);
    lp.frequency.exponentialRampToValueAtTime(base, at+(s ? rise+decay : gate));
    grit.curve = kit.curve;
    const volume = amplitude * .40;
    vca.gain.setValueAtTime(0, at);
    osc.connect(lp); lp.connect(grit); grit.connect(vca);
    if (!s) {
      // Keep the original machine's envelope for patches saved without synth controls.
      vca.gain.linearRampToValueAtTime(volume * (kick ? .35 : 1), at+.004);
      if (kick) vca.gain.linearRampToValueAtTime(volume, at+Math.min(.054, gate*.65));
      vca.gain.linearRampToValueAtTime(volume * (tied ? .94 : .65), at+gate);
      vca.gain.linearRampToValueAtTime(0, at+gate+(tied ? .006 : .025));
      vca.connect(bus);
    } else {
      // Short steps may end before attack/decay is finished. Release from
      // the level actually reached instead of jumping to an arbitrary sustain.
      const reached = volume * Math.min(1, gate / attack);
      const fall = clamp(gate-attack, 0, decay);
      const sustainLevel = tied ? Math.max(.94,sustain) : sustain;
      const held = reached * (1 - (1-sustainLevel) * fall/decay);
      vca.gain.linearRampToValueAtTime(reached, at+Math.min(gate, attack));
      if (fall>0) vca.gain.linearRampToValueAtTime(held, at+attack+fall);
      if (gate>attack+fall) vca.gain.setValueAtTime(held, at+gate);
      vca.gain.linearRampToValueAtTime(0, at+gate+release);
      if (kick) {
        const duck = ctx.createGain();
        duck.gain.setValueAtTime(.35, at);
        duck.gain.linearRampToValueAtTime(1, at+Math.min(.054, gate*.65));
        vca.connect(duck).connect(bus);
      } else vca.connect(bus);
    }
    osc.start(at); osc.stop(at+gate+release+.003);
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
    guard?.mark(state, at, length);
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
  function skip(step, count = 1) {
    if (step === 0) barNumber += count;
    previousNote = null;
  }
  return { fx, effects, sequence, audition, skip, dispose, guard };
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
      // A slightly larger device buffer gives mobile render callbacks more
      // headroom. Live pads still trigger directly, not through the grid queue.
      this.ctx = new Realtime({latencyHint:globalThis.navigator?.maxTouchPoints ? 'balanced' : 'interactive'});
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
    const rack = instrument(ctx, output, loadGuard(ctx));
    output.connect(this.master);
    const run = this.run = { rack, output, bpm:137 };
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
    let index = 0, at = ctx.currentTime + .032, timing;
    const heads = [];
    const schedule = () => {
      if (this.run !== run || ctx.state !== 'running') return;
      const now = ctx.currentTime;
      const bridged = rack.guard?.armed(at);
      // Recover on the original tempo grid, even if a throttled tab missed
      // many whole bars. Don't re-trigger the cached hit partway through it.
      if (timing && at < now + .006) {
        const bar = 240 / timing.bpm;
        const missedBars = Math.max(0, Math.floor((now - at) / bar));
        if (missedBars) {
          at += missedBars * bar;
          rack.skip(0, missedBars);
        }
        while (at < now + .006) {
          const length = duration(timing, index);
          if (!bridged && at + length > now + .010) break;
          // Never consume a pending bank on a missed downbeat: the old bar
          // already started in the guard. Switch on the next live step 0.
          rack.skip(index);
          at += length;
          index = (index + 1) % 16;
        }
      }
      // Extra cushion during startup, after an edit, or without a worklet.
      // Reduce it once a whole dry bar is available to keep edits responsive.
      const horizon = now + (bridged ? .20 : .32);
      while (at < horizon) {
        const state = getState(index);
        run.bpm = tempo(state);
        timing = {bpm:run.bpm, swing:state.swing};
        const length = duration(state, index);
        const heardAt = Math.max(at, now + .004);
        rack.sequence(state, index, heardAt, Math.max(.001, at + length - heardAt));
        heads.push({step:index, time:heardAt});
        at += length;
        index = (index + 1) % 16;
      }
      // Audio first. Collapse stale playhead paints instead of firing a burst
      // of competing UI timeouts after a long layout, export or collection.
      let current;
      while (heads.length && heads[0].time <= now + .003) current = heads.shift();
      if (current) this.onStep(current.step);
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
    const now = this.ctx.currentTime;
    run.output.gain.setValueAtTime(1, now);
    run.output.gain.linearRampToValueAtTime(0, now+.012);
    setTimeout(() => {
      run.output.disconnect();
      run.rack.dispose();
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
      // Only warm the live rack. Printed pads enter after its effects chain,
      // so a four-bar capture must start on bar 1, not bar 3 of the print.
      const warm = {...state, loops:[]};
      let at = 0;
      for (let i=0; i<(bars+2)*16; i++) {
        const step = i%16, length = duration(state, step);
        rack.sequence(i<32 ? warm : state, step, at, length);
        at += length;
      }
      return pcmWav(await ctx.startRendering(), start, size);
    } finally { rack.dispose(); }
  }
}
