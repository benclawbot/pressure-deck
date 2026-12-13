/** Pressure Deck signal path. The same graph runs in realtime and in WAV bounces. */
const DEFAULTS = {
  cutoff: .97, drive: .23, delay: .16, reverb: .12,
  chorus: 0, crush: 0, pan: 0, highpass: 0,
  division: 3, throw: false, bypass: false
};
const DIVISIONS = [.5, 1, 1.5, 2, 3, 4]; // multiples of a sixteenth note
const CONTROLS = ['cutoff', 'drive', 'delay', 'reverb', 'chorus', 'crush', 'pan', 'highpass'];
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
// Symmetrical signed four-bit reduction with a true zero. Crossfade the noise
// into the clean path instead of rebuilding the transfer curve while playing.
const crushCurve = Float32Array.from({ length: 8193 }, (_, i) => Math.round((i / 4096 - 1) * 7) / 7);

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
  const highpass = filter('highpass', 17);
  const pre = gain();
  const saturator = shape(driveCurve);
  saturator.oversample = '2x';
  const trim = gain();
  const clean = gain();
  const crushed = gain(0);
  const cutoff = filter('lowpass', maxHz);
  const sum = gain();
  input.connect(highpass).connect(pre).connect(saturator).connect(trim);
  trim.connect(clean).connect(cutoff);
  trim.connect(shape(crushCurve)).connect(crushed).connect(cutoff);
  cutoff.connect(sum);

  // Keep the sub and kick fundamental dry. Echo colour darkens on each repeat.
  const sends = filter('highpass', 225);
  cutoff.connect(sends);
  const send = gain(0);
  sends.connect(send);
  // Each stereo lane has a fixed delay while audible. Retiming an inactive
  // lane avoids a pitch bend in the echo; crossfading leaves the dry beat alone.
  const echoes = [0, 1].map(i => {
    const gate = gain(i ? 0 : 1), mix = gain(i ? 0 : 1), feedback = gain(.44);
    const echoIn = own(ctx.createChannelMerger(2)), echo = own(ctx.createDelay(2));
    const returns = own(ctx.createChannelSplitter(2));
    send.connect(gate).connect(echoIn, 0, 0);
    echoIn.connect(echo).connect(filter('lowpass', 4700)).connect(returns);
    [-.48, .48].forEach((pan, ch) => {
      const side = ctx.createStereoPanner ? own(ctx.createStereoPanner()) : gain();
      if (side.pan) side.pan.value = pan;
      returns.connect(side, ch).connect(mix);
    });
    mix.connect(sum);
    returns.connect(feedback, 0).connect(echoIn, 0, 1);
    returns.connect(gain(.49), 1).connect(filter('highpass', 270)).connect(echoIn, 0, 0);
    return {gate, mix, feedback, echo};
  });
  let echoLane=0, echoSeconds=null, echoReady=0;
  function retimeEcho(seconds, at, initial){
    if(initial){echoes.forEach(l=>{l.echo.delayTime.value=seconds});echoSeconds=seconds;return;}
    if(Math.abs(seconds-echoSeconds)<.00001)return;
    if(first){echoes.forEach(l=>l.echo.delayTime.setValueAtTime(seconds,at));echoSeconds=seconds;return;}
    const old=echoes[echoLane],next=echoes[1-echoLane];
    const switchAt=Math.max(at,echoReady);
    next.echo.delayTime.setValueAtTime(seconds,switchAt);
    old.gate.gain.setTargetAtTime(0,switchAt,.025);
    next.gate.gain.setTargetAtTime(1,switchAt,.022);
    old.mix.gain.setTargetAtTime(0,switchAt,.038);
    next.mix.gain.setTargetAtTime(1,switchAt,.038);
    echoReady=switchAt+.16;echoLane=1-echoLane;echoSeconds=seconds;
  }

  const roomSend = gain(0);
  const convolver = own(ctx.createConvolver());
  convolver.normalize = false;
  convolver.buffer = roomImpulse(ctx);
  sends.connect(roomSend).connect(convolver).connect(filter('lowpass', 6600)).connect(sum);

  // Opposing pitch movement on the two room sides. Both clocks start at the
  // first scheduled step so bar-length prints have repeatable LFO phase.
  const chorusClock = own(ctx.createOscillator());
  const chorusSend = gain(0);
  sends.connect(chorusSend);
  const chorusOut = own(ctx.createChannelMerger(2));
  for (let i = 0; i < 2; i++) {
    const voice = own(ctx.createDelay(.04));
    voice.delayTime.value = i ? .018 : .013;
    chorusClock.connect(gain(i ? -.004 : .004)).connect(voice.delayTime);
    chorusSend.connect(voice).connect(chorusOut, 0, i);
  }
  chorusOut.connect(sum);

  // Modulate stereo gains in opposition, without folding either channel into
  // its neighbour. Preserve average power when the depth is turned up.
  const panClock = own(ctx.createOscillator());
  const split = own(ctx.createChannelSplitter(2));
  const stereo = own(ctx.createChannelMerger(2));
  sum.channelCountMode = 'explicit';
  sum.channelCount = 2;
  sum.connect(split);
  const panSides = [-1, 1].map((sign, i) => {
    const level = gain();
    const motion = gain(0);
    panClock.connect(motion).connect(level.gain);
    split.connect(level, i).connect(stereo, 0, i);
    return { level, motion, sign };
  });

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
  const wet = gain();
  const bypass = gain(0);
  stereo.connect(wet).connect(compressor);
  input.connect(bypass).connect(compressor);
  compressor.connect(gain(.81 / 3)).connect(guard)
    .connect(analyser).connect(destination);

  const values = { ...DEFAULTS };
  let tempo = 137;
  let first = true;
  let disposed = false;
  const scheduled = new Map();
  function apply(when, init = false) {
    const { drive, delay, reverb, highpass: hp, crush, pan, chorus } = values;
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
    write(highpass.frequency, 17 * (Math.min(4800, maxHz) / 17) ** hp);
    write(highpass.Q, -3.01 + 2.5 * Math.sin(Math.PI * hp));
    write(clean.gain, 1 - crush);
    write(crushed.gain, crush);
    write(cutoff.frequency, 110 * (maxHz / 110) ** values.cutoff, .009);
    write(cutoff.Q, -3.01 + 4.5 * Math.sin(Math.PI * values.cutoff));
    // Alternating tempo-synced taps. Return gains stay open on release,
    // so a throw rings out naturally even when the regular send is zero.
    retimeEcho(15 * values.division / tempo, when, init);
    write(send.gain, values.bypass ? 0 : values.throw ? .72 : .59 * delay ** 1.18, .006);
    echoes.forEach(lane=>write(lane.feedback.gain, values.throw ? .64 : .43 + .17 * delay, .05));
    write(roomSend.gain, values.bypass ? 0 : .52 * reverb ** 1.13);
    write(chorusClock.frequency, tempo / 240, .025);
    write(chorusSend.gain, .57 * chorus);
    write(panClock.frequency, tempo / 120, .025);
    const depth = .94 * pan;
    const balance = 1 / Math.sqrt(1 + depth * depth / 2);
    for (const { level, motion, sign } of panSides) {
      write(level.gain, balance);
      write(motion.gain, sign * depth * balance);
    }
    write(wet.gain, values.bypass ? 0 : 1, .006);
    write(bypass.gain, values.bypass ? 1 : 0, .006);
  }
  apply(0, true);

  function set(fx = {}, bpm = tempo, when = ctx.currentTime) {
    if (disposed) return;
    for (const key of CONTROLS) {
      if (Number.isFinite(fx?.[key])) values[key] = clamp(fx[key], 0, 1);
    }
    if (fx?.throw !== undefined) values.throw = !!fx.throw;
    if (fx?.bypass !== undefined) values.bypass = !!fx.bypass;
    if (DIVISIONS.includes(fx?.division)) values.division = fx.division;
    if (Number.isFinite(bpm)) tempo = clamp(bpm, 30, 320);
    const now = ctx.currentTime;
    const start = Number.isFinite(when) ? Math.max(now, when) : now;
    apply(start);
    if (first) {
      chorusClock.start(start);
      panClock.start(start);
    }
    first = false;
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    if (!first) {
      chorusClock.stop();
      panClock.stop();
    }
    for (const node of nodes) node.disconnect();
    scheduled.clear();
  }

  return { input, loopInput, analyser, set, dispose };
}
