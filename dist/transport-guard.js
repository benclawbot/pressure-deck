// A safety lane on the audio render thread, not another transport or an
// amplitude detector. A silent step is *covered*, just like a kick drum.
//
// The original, mono sequencer signal is always routed directly to the live
// effects. This parallel branch normally adds exactly zero. If the UI misses
// its scheduling deadline, add (last bar - current input) so there is just one
// dry groove, including during a long release. Pads, loop returns and effects
// tails are deliberately outside this history. No data is sent off the node.
class TransportGuard extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'coverage', defaultValue: 0, automationRate: 'a-rate' },
      { name: 'revision', defaultValue: 0, automationRate: 'a-rate' }
    ];
  }
  constructor() {
    super();
    // The slowest supported tempo is 40 BPM (one 6 second bar).
    this.ring = new Float32Array(Math.ceil(sampleRate * 6) + 2);
    this.fade = 1 / Math.max(1, Math.round(sampleRate * .001));
    this.write = this.filled = this.period = this.revision = this.mix = 0;
    this.closed = false;
    this.port.onmessage = () => { this.closed = true; };
  }
  process(inputs, outputs, params) {
    if (this.closed) return false;
    const input = inputs[0][0], out = outputs[0][0];
    const coverage = params.coverage, revision = params.revision;
    const ring = this.ring, size = ring.length, fade = this.fade;
    let p = this.write, filled = this.filled, period = this.period;
    let mix = this.mix, rev = this.revision;
    for (let i = 0; i < out.length; ++i) {
      const stamp = revision.length === 1 ? revision[0] : revision[i];
      if (stamp !== rev) {
        // No old hit (especially a deleted mic take) may cross edits.
        rev = stamp;
        filled = period = mix = 0;
      }
      const frames = coverage.length === 1 ? coverage[0] : coverage[i];
      const dry = input ? input[i] : 0;
      if (frames > 0) {
        period = Math.round(frames);
        mix = Math.max(0, mix - fade);
      } else if (period && filled >= period - 1) {
        // A rounded bar may be one sample shorter on this pass.
        period = Math.min(filled, period);
        mix = Math.min(1, mix + fade);
      } else {
        // No complete, matching bar yet: never guess or repeat a fragment.
        filled = period = mix = 0;
      }
      let delta = 0;
      if (mix > 0) {
        const read = p - period;
        delta = (ring[read < 0 ? read + size : read] - dry) * mix;
      }
      out[i] = delta;
      ring[p] = dry + delta;
      if (++p === size) p = 0;
      if (period && filled < size) ++filled;
    }
    this.write = p; this.filled = filled; this.period = period;
    this.mix = mix; this.revision = rev;
    return true;
  }
}
registerProcessor('pressure-transport-guard', TransportGuard);
