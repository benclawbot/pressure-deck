/** Pressure Deck signal path. The same graph runs in realtime and in WAV bounces. */
const DEFAULTS = { cutoff: .97, drive: .23, delay: .16, reverb: .12, throw: false };
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// A linear centre preserves transients at zero drive. Soft shoulders round peaks
// without the discontinuities of a hard clip. Input is scaled down by 3 before
// each shaper so its [-1, 1] domain has headroom for summed tracks and echoes.
function shoulder(knee, ceiling) {
  const curve = new Float32Array(8193);
  const width = ceiling - knee;
  for (let i = 0; i < curve.length; i++) {
    const x = (i / 4096 - 1) * 3;
    const a = Math.abs(x);
    curve[i] = a <= knee ? x : Math.sign(x) * (knee + width * Math.tanh((a - knee) / width));
  }
  return curve;
}
const driveCurve = shoulder(.5, .86);
const safetyCurve = shoulder(.74, .94);

// A short, asymmetrical stereo room. Fixed seeds make repeated exports identical.
// Normalize by impulse energy, not by peak: a different hardware sample rate
// should not change the wet/dry balance. Reuse the room across transport restarts.
let room;
function roomImpulse(ctx) {
  const rate = ctx.sampleRate;
  if (room && room.sampleRate === rate) return room;
  room = ctx.createBuffer(2, Math.ceil(1.56 * rate), rate);
  const early = [[.014, .22], [.021, -.17], [.033, .128], [.047, .09], [.064, -.076]];
  for (let ch = 0; ch < 2; ch++) {
    const data = room.getChannelData(ch);
    const start = Math.floor((.017 + .002 * ch) * rate);
    let seed = ch ? 0x274a8213 : 0x14d953e7;
    const gain = .037 * Math.sqrt(44100 / rate);
    for (let i = start; i < data.length; i++) {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      const t = (i - start) / rate;
      data[i] = seed / 2147483648 * gain * Math.min(1, t * 42) * Math.exp(-4.65 * t);
    }
    early.forEach(([time, amp], i) => {
      data[Math.floor((time + ch * (i % 2 ? -.0028 : .0016)) * rate)] += amp;
    });
    let energy = 0;
    for (const x of data) energy += x * x;
    const scale = 1 / Math.sqrt(energy);
    for (let i = 0; i < data.length; i++) data[i] *= scale;
  }
  return room;
}

export function buildFX(ctx, destination = ctx.destination) {
  const nodes = [];
  const own = node => { nodes.push(node); return node; };
  const gain = (value = 1) => {
    const node = own(ctx.createGain());
    node.gain.value = value;
    return node;
  };
  const maxHz = Math.min(19000, ctx.sampleRate * .45);
  const filter = (type, hz, q = -3.01) => {
    const node = own(ctx.createBiquadFilter());
    node.type = type;
    node.frequency.value = Math.min(hz, maxHz);
    node.Q.value = q; // Web Audio high/low-pass Q is in dB.
    return node;
  };
  const shape = curve => {
    const node = own(ctx.createWaveShaper());
    node.curve = curve;
    return node;
  };

  const input = gain();
  const pre = gain();
  const saturator = shape(driveCurve);
  saturator.oversample = '2x';
  const trim = gain();
  const cutoff = filter('lowpass', maxHz);
  const sum = gain();
  input.connect(filter('highpass', 17)).connect(pre).connect(saturator)
    .connect(trim).connect(cutoff).connect(sum);

  // Keep the sub and kick fundamental dry. Echo colour darkens on each repeat.
  const sends = filter('highpass', 225);
  cutoff.connect(sends);
  const send = gain(0);
  const feedback = gain(.44);
  const taps = [-.48, .48].map(pan => {
    const line = own(ctx.createDelay(2));
    const tone = filter('lowpass', 4700);
    line.connect(tone);
    const side = ctx.createStereoPanner ? own(ctx.createStereoPanner()) : gain();
    if (side.pan) side.pan.value = pan;
    tone.connect(side).connect(sum);
    return { line, tone };
  });
  sends.connect(send).connect(taps[0].line);
  taps[0].tone.connect(feedback).connect(taps[1].line);
  taps[1].tone.connect(gain(.49)).connect(filter('highpass', 270)).connect(taps[0].line);

  const roomSend = gain(0);
  const convolver = own(ctx.createConvolver());
  convolver.normalize = false;
  convolver.buffer = roomImpulse(ctx);
  sends.connect(roomSend).connect(convolver).connect(filter('lowpass', 6600)).connect(sum);

  // Light bus glue; the final memoryless ceiling also catches the first samples
  // of a transient, before the compressor's envelope has had time to respond.
  const compressor = own(ctx.createDynamicsCompressor());
  compressor.threshold.value = -5.5;
  compressor.knee.value = 5;
  compressor.ratio.value = 2.6;
  compressor.attack.value = .004;
  compressor.release.value = .095;
  const analyser = own(ctx.createAnalyser());
  analyser.fftSize = 1024;
  analyser.smoothingTimeConstant = .72;
  // Printed stereo loops already include the whole rack. Return them at unity
  // below the knee, through the same peak guard and scope but no second rack.
  const guard = shape(safetyCurve);
  const loopInput = gain(1 / 3);
  loopInput.connect(guard);
  sum.connect(compressor).connect(gain(.81 / 3)).connect(guard)
    .connect(analyser).connect(destination);

  let values = { ...DEFAULTS };
  let tempo = 137;
  let first = true;
  let disposed = false;
  const scheduled = new Map();
  function apply(when, init = false) {
    const { drive, delay, reverb } = values;
    const write = (param, value, lag = .012) => {
      if (init) {
        param.value = value;
        return;
      }
      const previous = scheduled.get(param);
      if (previous && previous.time > when) {
        if (param.cancelAndHoldAtTime) param.cancelAndHoldAtTime(when);
        else param.cancelScheduledValues(when);
      } else if (previous && previous.value === value) {
        return; // no new automation when only the sequencer step changed
      }
      if (first) param.setValueAtTime(value, when);
      else param.setTargetAtTime(value, when, lag);
      scheduled.set(param, { value, time: when });
    };
    write(pre.gain, (.5 + 3.6 * drive ** 1.75) / 3);
    write(trim.gain, 2 / (1 + drive ** .92));
    write(cutoff.frequency, 110 * (maxHz / 110) ** values.cutoff, .009);
    write(cutoff.Q, -3.01 + 4.5 * Math.sin(Math.PI * values.cutoff));
    // Two alternating dotted-eighth taps. Return gains stay open on release,
    // so a throw rings out naturally even when the regular send is zero.
    for (const { line } of taps) write(line.delayTime, 45 / tempo, .038);
    write(send.gain, values.throw ? .72 : .59 * delay ** 1.18, .006);
    write(feedback.gain, values.throw ? .64 : .43 + .17 * delay, .05);
    write(roomSend.gain, .52 * reverb ** 1.13);
  }
  apply(0, true);

  function set(fx = {}, bpm = tempo, when = ctx.currentTime) {
    if (disposed) return;
    for (const key of ['cutoff', 'drive', 'delay', 'reverb']) {
      if (Number.isFinite(fx?.[key])) values[key] = clamp(fx[key], 0, 1);
    }
    if (fx?.throw !== undefined) values.throw = !!fx.throw;
    if (Number.isFinite(bpm)) tempo = clamp(bpm, 30, 320);
    const now = ctx.currentTime;
    apply(Number.isFinite(when) ? Math.max(now, when) : now);
    first = false;
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    for (const node of nodes) node.disconnect();
    scheduled.clear();
  }

  return { input, loopInput, analyser, set, dispose };
}
