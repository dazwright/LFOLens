import type {
  FilterMode,
  LfoSlot,
  LiveTelemetry,
  PlayPattern,
} from '../types/plugin';
import { evaluateWaveform, SYNC_DIVISIONS } from './waveforms';
import { createDefaultParams } from '../data/stripPlugins';

const CHORD_PROGRESSION: Array<{ name: string; notes: number[] }> = [
  { name: 'Cm9', notes: [48, 55, 58, 62, 63] },
  { name: 'Fm9', notes: [41, 53, 56, 60, 63] },
  { name: 'AbMaj7', notes: [44, 51, 55, 60, 63] },
  { name: 'G7alt', notes: [43, 50, 53, 59, 63] },
];

function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

function makeDriveCurve(amount: number): Float32Array<ArrayBuffer> {
  const k = Math.max(0.01, amount * 28);
  const samples = 512;
  const curve = new Float32Array(new ArrayBuffer(samples * 4));
  for (let i = 0; i < samples; i++) {
    const x = (i * 2) / samples - 1;
    curve[i] = ((3 + k) * x * 20 * (Math.PI / 180)) / (Math.PI + k * Math.abs(x));
  }
  return curve;
}

function createSpringImpulse(ctx: AudioContext, duration = 2.4): AudioBuffer {
  const rate = ctx.sampleRate;
  const length = Math.floor(rate * duration);
  const impulse = ctx.createBuffer(2, length, rate);
  for (let ch = 0; ch < 2; ch++) {
    const data = impulse.getChannelData(ch);
    for (let i = 0; i < length; i++) {
      const t = i / length;
      const decay = Math.pow(1 - t, 2.8);
      const scatter = i < rate * 0.04 ? Math.sin(i * 0.08 * (ch + 1)) * 0.4 : 0;
      data[i] = ((Math.random() * 2 - 1) * 0.8 + scatter) * decay;
    }
  }
  return impulse;
}

interface ActiveVoice {
  osc1: OscillatorNode;
  osc2: OscillatorNode;
  subOsc: OscillatorNode;
  voiceGain: GainNode;
  baseFreq: number;
}

/**
 * Evaluates an ADS (Attack-Decay-Sustain) envelope at elapsed seconds since trigger.
 * - attackNorm 0..1 maps to 0.002s .. 2.4s
 * - decayNorm  0..1 maps to 0.03s  .. 3.0s
 * - sustainNorm 0..1 maps to 0 .. 1
 */
export function evaluateAdsEnvelope(
  elapsedSec: number,
  attackNorm: number,
  decayNorm: number,
  sustainNorm: number
): number {
  const attackSec = 0.002 + Math.pow(attackNorm, 1.8) * 2.4;
  const decaySec = 0.03 + Math.pow(decayNorm, 1.8) * 3.0;

  if (elapsedSec < attackSec) {
    return Math.max(0, Math.min(1, elapsedSec / attackSec));
  }
  const decayElapsed = elapsedSec - attackSec;
  if (decayElapsed < decaySec) {
    const progress = decayElapsed / decaySec;
    const curve = Math.pow(1 - progress, 1.6);
    return sustainNorm + (1 - sustainNorm) * curve;
  }
  return sustainNorm;
}

export class LfoLensAudioEngine {
  private ctx: AudioContext | null = null;
  private isPlaying = false;
  private bpm = 108; // Host DAW Tempo
  private dawBeatPos = 0; // Master DAW beat grid accumulator for tight tempo sync
  private pattern: PlayPattern = 'chords';
  private filterMode: FilterMode = 'lowpass';
  private masterVolume = 0.78;
  private wetDryMix = 1.0; // 0 = 100% Dry, 1 = 100% Wet
  private lfoLensBypassed = false;
  private pluginBypassed: Record<string, boolean> = {};
  private preampInstalled = false;

  private baseParams: Record<string, number> = createDefaultParams();
  private lfos: LfoSlot[] = [];

  // Audio Graph Nodes
  private synthBus: GainNode | null = null;
  private synthToneFilter: BiquadFilterNode | null = null;
  private lensDryGain: GainNode | null = null;
  private lensWetGain: GainNode | null = null;
  private lensDriveShaper: WaveShaperNode | null = null;
  private lensFilter: BiquadFilterNode | null = null;
  private lensGateGain: GainNode | null = null;
  private lensPanner: StereoPannerNode | null = null;

  // Tape Echo
  private echoDry: GainNode | null = null;
  private echoWet: GainNode | null = null;
  private echoDelay: DelayNode | null = null;
  private echoFeedback: GainNode | null = null;
  private echoToneFilter: BiquadFilterNode | null = null;

  // Chorus & Reverb
  private chorusDelay: DelayNode | null = null;
  private chorusLfo: OscillatorNode | null = null;
  private chorusDepthGain: GainNode | null = null;
  private reverbDry: GainNode | null = null;
  private reverbWet: GainNode | null = null;
  private reverbToneFilter: BiquadFilterNode | null = null;

  // Optional PH-76 Preamp
  private preampShaper: WaveShaperNode | null = null;
  private preampTiltFilter: BiquadFilterNode | null = null;
  private preampTrim: GainNode | null = null;

  // Master & Metering
  private masterGain: GainNode | null = null;
  private analyserL: AnalyserNode | null = null;
  private analyserR: AnalyserNode | null = null;
  private meterBufferL = new Float32Array(256);
  private meterBufferR = new Float32Array(256);

  // Voices & Sequencer
  private activeVoices: ActiveVoice[] = [];
  private seqTimer: number | null = null;
  private stepIndex = 0;
  private chordIndex = 0;

  // Modulation & Per-LFO ADS Envelope Tracking
  private rafId: number | null = null;
  private lastTickTime = 0;
  private lfoContinuousPhase: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 };
  private lfoSmoothedOut: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 };
  private lfoEnvStartMs: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 };
  private lastDriveVal = -1;
  private lastPreampDrive = -1;

  public telemetry: LiveTelemetry = {
    lfoOutputs: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 },
    lfoPhases: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 },
    lfoEnvLevels: { 1: 1, 2: 1, 3: 1, 4: 1, 5: 1, 6: 1 },
    effectiveParams: { ...this.baseParams },
    vuLeft: 0,
    vuRight: 0,
    peakLeft: false,
    peakRight: false,
    activeChordName: 'Cm9',
    isPlaying: false,
  };

  private listeners = new Set<() => void>();

  constructor() {
    const now = performance.now();
    for (let i = 1; i <= 6; i++) {
      this.lfoEnvStartMs[i] = now;
    }
    this.startAnimationLoop();
  }

  public subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  public setLfos(lfos: LfoSlot[]): void {
    this.lfos = lfos;
  }

  public setBaseParams(params: Record<string, number>): void {
    this.baseParams = { ...params };
  }

  public setParam(id: string, value: number): void {
    this.baseParams[id] = Math.max(0, Math.min(1, value));
  }

  public setBpm(bpm: number): void {
    this.bpm = Math.max(40, Math.min(240, bpm));
    if (this.isPlaying && this.pattern !== 'manual') {
      this.restartSequencer();
    }
  }

  public setWetDryMix(mix: number): void {
    this.wetDryMix = Math.max(0, Math.min(1, mix));
    if (this.ctx && this.lensDryGain && this.lensWetGain) {
      const t = this.ctx.currentTime;
      const wet = this.lfoLensBypassed ? 0 : this.wetDryMix;
      this.lensWetGain.gain.setTargetAtTime(wet, t, 0.015);
      this.lensDryGain.gain.setTargetAtTime(1 - wet, t, 0.015);
    }
  }

  public setFilterMode(mode: FilterMode): void {
    this.filterMode = mode;
    if (this.lensFilter) {
      this.lensFilter.type = mode;
    }
  }

  public setPattern(pattern: PlayPattern): void {
    this.pattern = pattern;
    if (this.isPlaying) {
      this.stopAllVoices();
      this.restartSequencer();
    }
  }

  public setMasterVolume(vol: number): void {
    this.masterVolume = Math.max(0, Math.min(1, vol));
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.masterVolume * 0.55, this.ctx.currentTime, 0.02);
    }
  }

  public setLfoLensBypass(bypassed: boolean): void {
    this.lfoLensBypassed = bypassed;
    if (this.ctx && this.lensDryGain && this.lensWetGain) {
      const t = this.ctx.currentTime;
      const wet = bypassed ? 0 : this.wetDryMix;
      this.lensWetGain.gain.setTargetAtTime(wet, t, 0.015);
      this.lensDryGain.gain.setTargetAtTime(1 - wet, t, 0.015);
    }
  }

  public setPluginBypass(pluginId: string, bypassed: boolean): void {
    this.pluginBypassed[pluginId] = bypassed;
  }

  public setPreampInstalled(installed: boolean): void {
    this.preampInstalled = installed;
  }

  public triggerLfoEnvelope(lfoId?: number): void {
    const now = performance.now();
    if (lfoId !== undefined) {
      this.lfoEnvStartMs[lfoId] = now;
      return;
    }
    for (const lfo of this.lfos) {
      if (lfo.envRetrig) {
        this.lfoEnvStartMs[lfo.id] = now;
      }
    }
  }

  private ensureAudioContext(): AudioContext {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') {
        void this.ctx.resume();
      }
      return this.ctx;
    }

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AudioCtx();
    this.ctx = ctx;

    this.synthBus = ctx.createGain();
    this.synthBus.gain.value = 0.65;

    this.synthToneFilter = ctx.createBiquadFilter();
    this.synthToneFilter.type = 'lowpass';
    this.synthToneFilter.frequency.value = 2600;
    this.synthToneFilter.Q.value = 1.2;

    this.lensDryGain = ctx.createGain();
    this.lensDryGain.gain.value = 1 - this.wetDryMix;
    this.lensWetGain = ctx.createGain();
    this.lensWetGain.gain.value = this.wetDryMix;

    this.lensDriveShaper = ctx.createWaveShaper();
    this.lensDriveShaper.oversample = '2x';
    this.lensDriveShaper.curve = makeDriveCurve(0.01);

    this.lensFilter = ctx.createBiquadFilter();
    this.lensFilter.type = this.filterMode;
    this.lensFilter.frequency.value = 18000;
    this.lensFilter.Q.value = 0.7;

    this.lensGateGain = ctx.createGain();
    this.lensGateGain.gain.value = 1.0;

    this.lensPanner = ctx.createStereoPanner();
    this.lensPanner.pan.value = 0;

    // RE-77 Tape Echo
    const echoInput = ctx.createGain();
    const echoOutput = ctx.createGain();
    this.echoDry = ctx.createGain();
    this.echoWet = ctx.createGain();
    this.echoDelay = ctx.createDelay(1.2);
    this.echoDelay.delayTime.value = 0.34;
    this.echoFeedback = ctx.createGain();
    this.echoFeedback.gain.value = 0.38;
    this.echoToneFilter = ctx.createBiquadFilter();
    this.echoToneFilter.type = 'lowpass';
    this.echoToneFilter.frequency.value = 2400;

    echoInput.connect(this.echoDry);
    this.echoDry.connect(echoOutput);

    echoInput.connect(this.echoDelay);
    this.echoDelay.connect(this.echoToneFilter);
    this.echoToneFilter.connect(this.echoFeedback);
    this.echoFeedback.connect(this.echoDelay);
    this.echoToneFilter.connect(this.echoWet);
    this.echoWet.connect(echoOutput);

    // SR-72 Chorus & Reverb
    const spaceInput = ctx.createGain();
    const chorusOut = ctx.createGain();
    this.chorusDelay = ctx.createDelay(0.06);
    this.chorusDelay.delayTime.value = 0.018;
    this.chorusLfo = ctx.createOscillator();
    this.chorusLfo.type = 'sine';
    this.chorusLfo.frequency.value = 0.85;
    this.chorusDepthGain = ctx.createGain();
    this.chorusDepthGain.gain.value = 0.004;
    this.chorusLfo.connect(this.chorusDepthGain);
    this.chorusDepthGain.connect(this.chorusDelay.delayTime);
    this.chorusLfo.start();

    spaceInput.connect(chorusOut);
    spaceInput.connect(this.chorusDelay);
    const chorusWetGain = ctx.createGain();
    chorusWetGain.gain.value = 0.45;
    this.chorusDelay.connect(chorusWetGain);
    chorusWetGain.connect(chorusOut);

    const reverbOut = ctx.createGain();
    this.reverbDry = ctx.createGain();
    this.reverbWet = ctx.createGain();
    const convolver = ctx.createConvolver();
    convolver.buffer = createSpringImpulse(ctx, 2.3);
    this.reverbToneFilter = ctx.createBiquadFilter();
    this.reverbToneFilter.type = 'lowpass';
    this.reverbToneFilter.frequency.value = 3400;

    chorusOut.connect(this.reverbDry);
    this.reverbDry.connect(reverbOut);

    chorusOut.connect(convolver);
    convolver.connect(this.reverbToneFilter);
    this.reverbToneFilter.connect(this.reverbWet);
    this.reverbWet.connect(reverbOut);

    // Optional PH-76 Preamp
    this.preampShaper = ctx.createWaveShaper();
    this.preampShaper.curve = makeDriveCurve(0.05);
    this.preampTiltFilter = ctx.createBiquadFilter();
    this.preampTiltFilter.type = 'highshelf';
    this.preampTiltFilter.frequency.value = 1100;
    this.preampTiltFilter.gain.value = 0;
    this.preampTrim = ctx.createGain();
    this.preampTrim.gain.value = 0.9;

    // Master & Metering
    this.masterGain = ctx.createGain();
    this.masterGain.gain.value = this.masterVolume * 0.55;

    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -6;
    limiter.knee.value = 12;
    limiter.ratio.value = 8;
    limiter.attack.value = 0.005;
    limiter.release.value = 0.12;

    const splitter = ctx.createChannelSplitter(2);
    this.analyserL = ctx.createAnalyser();
    this.analyserR = ctx.createAnalyser();
    this.analyserL.fftSize = 256;
    this.analyserR.fftSize = 256;
    this.analyserL.smoothingTimeConstant = 0.72;
    this.analyserR.smoothingTimeConstant = 0.72;

    // Parallel Dry/Wet LFO Lens routing
    this.synthBus.connect(this.synthToneFilter);
    this.synthToneFilter.connect(this.lensDryGain);
    this.lensDryGain.connect(echoInput);

    this.synthToneFilter.connect(this.lensDriveShaper);
    this.lensDriveShaper.connect(this.lensFilter);
    this.lensFilter.connect(this.lensGateGain);
    this.lensGateGain.connect(this.lensPanner);
    this.lensPanner.connect(this.lensWetGain);
    this.lensWetGain.connect(echoInput);

    echoOutput.connect(spaceInput);
    reverbOut.connect(this.preampShaper);
    this.preampShaper.connect(this.preampTiltFilter);
    this.preampTiltFilter.connect(this.preampTrim);
    this.preampTrim.connect(this.masterGain);
    this.masterGain.connect(limiter);
    limiter.connect(ctx.destination);
    limiter.connect(splitter);
    splitter.connect(this.analyserL, 0);
    splitter.connect(this.analyserR, 1);

    return ctx;
  }

  public async togglePlay(): Promise<boolean> {
    if (this.isPlaying) {
      this.stop();
      return false;
    } else {
      await this.start();
      return true;
    }
  }

  public async start(): Promise<void> {
    const ctx = this.ensureAudioContext();
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }
    this.dawBeatPos = 0; // Phase-lock beat grid cleanly to DAW transport start
    this.isPlaying = true;
    this.telemetry.isPlaying = true;
    this.restartSequencer();
  }

  public stop(): void {
    this.isPlaying = false;
    this.telemetry.isPlaying = false;
    if (this.seqTimer !== null) {
      window.clearInterval(this.seqTimer);
      this.seqTimer = null;
    }
    this.stopAllVoices();
  }

  private restartSequencer(): void {
    if (this.seqTimer !== null) {
      window.clearInterval(this.seqTimer);
      this.seqTimer = null;
    }
    if (!this.isPlaying) return;

    const beatMs = (60 / this.bpm) * 1000;

    if (this.pattern === 'drone') {
      this.triggerLfoEnvelope();
      this.triggerChord(CHORD_PROGRESSION[0].notes, CHORD_PROGRESSION[0].name, 0);
      return;
    }

    if (this.pattern === 'chords') {
      const fireChord = () => {
        const chord = CHORD_PROGRESSION[this.chordIndex % CHORD_PROGRESSION.length];
        this.chordIndex++;
        this.triggerLfoEnvelope();
        const releaseSec = 0.25 + (this.telemetry.effectiveParams['synth.decay'] ?? 0.55) * 1.4;
        this.triggerChord(chord.notes, chord.name, (beatMs * 3.85) / 1000 + releaseSec * 0.25);
      };
      fireChord();
      this.seqTimer = window.setInterval(fireChord, beatMs * 4);
      return;
    }

    if (this.pattern === 'arp') {
      const fireArp = () => {
        const chord = CHORD_PROGRESSION[Math.floor(this.stepIndex / 8) % CHORD_PROGRESSION.length];
        if (this.stepIndex % 8 === 0) {
          this.triggerLfoEnvelope();
        }
        const noteIdx = this.stepIndex % chord.notes.length;
        const octaveBump = this.stepIndex % 8 >= 5 ? 12 : 0;
        const note = chord.notes[noteIdx] + octaveBump;
        this.telemetry.activeChordName = chord.name;
        this.triggerNote(note, (beatMs * 0.45) / 1000);
        this.stepIndex++;
      };
      fireArp();
      this.seqTimer = window.setInterval(fireArp, beatMs * 0.5);
    }
  }

  public triggerManualChord(chordIdx: number): void {
    const ctx = this.ensureAudioContext();
    if (ctx.state === 'suspended') {
      void ctx.resume();
    }
    this.triggerLfoEnvelope();
    const chord = CHORD_PROGRESSION[chordIdx % CHORD_PROGRESSION.length];
    const releaseSec = 0.5 + (this.telemetry.effectiveParams['synth.decay'] ?? 0.55) * 1.8;
    this.triggerChord(chord.notes, chord.name, releaseSec);
  }

  private triggerChord(notes: number[], name: string, holdSeconds: number): void {
    this.stopAllVoices();
    this.telemetry.activeChordName = name;
    notes.forEach((n) => this.triggerNote(n, holdSeconds));
  }

  private triggerNote(midi: number, holdSeconds: number): void {
    if (!this.ctx || !this.synthBus) return;
    if (this.pluginBypassed['model-74-synth']) return;

    const now = this.ctx.currentTime;
    const baseFreq = midiToFreq(midi);
    const detuneNorm = this.telemetry.effectiveParams['synth.detune'] ?? 0.26;
    const subNorm = this.telemetry.effectiveParams['synth.sub'] ?? 0.35;
    const pitchNorm = this.telemetry.effectiveParams['synth.vibrato'] ?? 0.5;
    const pitchCents = (pitchNorm - 0.5) * 400;

    const osc1 = this.ctx.createOscillator();
    const osc2 = this.ctx.createOscillator();
    const subOsc = this.ctx.createOscillator();

    osc1.type = 'sawtooth';
    osc2.type = 'triangle';
    subOsc.type = 'sine';

    osc1.frequency.setValueAtTime(baseFreq, now);
    osc2.frequency.setValueAtTime(baseFreq, now);
    subOsc.frequency.setValueAtTime(baseFreq * 0.5, now);

    const spread = 2 + detuneNorm * 28;
    osc1.detune.setValueAtTime(-spread + pitchCents, now);
    osc2.detune.setValueAtTime(spread + pitchCents, now);
    subOsc.detune.setValueAtTime(pitchCents, now);

    const osc2Gain = this.ctx.createGain();
    osc2Gain.gain.value = 0.65;
    const subGain = this.ctx.createGain();
    subGain.gain.value = subNorm * 0.55;

    const voiceGain = this.ctx.createGain();
    voiceGain.gain.setValueAtTime(0.0001, now);
    voiceGain.gain.linearRampToValueAtTime(0.22, now + 0.025);

    osc1.connect(voiceGain);
    osc2.connect(osc2Gain);
    osc2Gain.connect(voiceGain);
    subOsc.connect(subGain);
    subGain.connect(voiceGain);
    voiceGain.connect(this.synthBus);

    osc1.start(now);
    osc2.start(now);
    subOsc.start(now);

    const voice: ActiveVoice = { osc1, osc2, subOsc, voiceGain, baseFreq };
    this.activeVoices.push(voice);

    if (holdSeconds > 0) {
      const release = 0.15 + (this.telemetry.effectiveParams['synth.decay'] ?? 0.55) * 0.85;
      voiceGain.gain.setValueAtTime(0.22, now + holdSeconds);
      voiceGain.gain.exponentialRampToValueAtTime(0.0001, now + holdSeconds + release);
      const stopAt = now + holdSeconds + release + 0.03;
      osc1.stop(stopAt);
      osc2.stop(stopAt);
      subOsc.stop(stopAt);
      window.setTimeout(() => {
        const idx = this.activeVoices.indexOf(voice);
        if (idx >= 0) this.activeVoices.splice(idx, 1);
      }, (holdSeconds + release + 0.1) * 1000);
    }
  }

  private stopAllVoices(): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const old = [...this.activeVoices];
    this.activeVoices = [];
    old.forEach((v) => {
      try {
        v.voiceGain.gain.cancelScheduledValues(now);
        v.voiceGain.gain.setTargetAtTime(0.0001, now, 0.025);
        v.osc1.stop(now + 0.12);
        v.osc2.stop(now + 0.12);
        v.subOsc.stop(now + 0.12);
      } catch {
        // Already stopped
      }
    });
  }

  private startAnimationLoop(): void {
    this.lastTickTime = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (now - this.lastTickTime) / 1000));
      this.lastTickTime = now;

      // Advance master DAW tempo beat clock
      this.dawBeatPos += dt * (this.bpm / 60);

      const modSums: Record<string, number> = {};

      for (const lfo of this.lfos) {
        let nextCont: number;
        if (lfo.syncMode) {
          // 100% Phase-locked to the Host DAW Tempo & Beat Grid
          const divEntry = SYNC_DIVISIONS.find((d) => d.id === lfo.syncDivision);
          const divBeats = divEntry ? divEntry.beats : 1;
          nextCont = this.dawBeatPos / divBeats;
        } else {
          const hz = lfo.rateHz;
          nextCont = (this.lfoContinuousPhase[lfo.id] ?? 0) + dt * hz;
        }
        this.lfoContinuousPhase[lfo.id] = nextCont;

        const cycleIdx = Math.floor(nextCont);
        const phaseOffset = (lfo.phase % 360) / 360;
        const rawPhase = ((nextCont % 1) + 1) % 1;
        this.telemetry.lfoPhases[lfo.id] = rawPhase;

        const rawWave = evaluateWaveform(
          lfo.waveform,
          rawPhase + phaseOffset,
          cycleIdx,
          lfo.id * 17,
          lfo.customNodes
        );

        const smoothCoeff =
          lfo.smooth <= 0.01 ? 1 : Math.min(1, dt * (1.5 + (1 - lfo.smooth) * 32));
        const prevSmoothed = this.lfoSmoothedOut[lfo.id] ?? rawWave;
        const smoothed = prevSmoothed + (rawWave - prevSmoothed) * smoothCoeff;
        this.lfoSmoothedOut[lfo.id] = smoothed;

        const elapsedEnvSec = Math.max(0, (now - (this.lfoEnvStartMs[lfo.id] ?? now)) / 1000);
        const envLevel = evaluateAdsEnvelope(
          elapsedEnvSec,
          lfo.attack,
          lfo.decay,
          lfo.sustain
        );
        this.telemetry.lfoEnvLevels[lfo.id] = envLevel;

        const envelopedOut = smoothed * envLevel;
        this.telemetry.lfoOutputs[lfo.id] = envelopedOut;

        if (lfo.enabled && !this.lfoLensBypassed && lfo.targetParamId) {
          const shaped = lfo.bipolar ? envelopedOut * 0.5 : (envelopedOut + 1) * 0.5;
          // Wet/Dry Mix smoothly scales LFO Lens modulation depth as well as internal DSP wet blend
          const contribution = shaped * lfo.depth * this.wetDryMix;
          modSums[lfo.targetParamId] = (modSums[lfo.targetParamId] ?? 0) + contribution;
        }
      }

      for (const paramId of Object.keys(this.baseParams)) {
        const base = this.baseParams[paramId];
        const delta = modSums[paramId] ?? 0;
        this.telemetry.effectiveParams[paramId] = Math.max(0, Math.min(1, base + delta));
      }

      this.applyAudioParameters();
      this.updateMeters();
      this.listeners.forEach((fn) => fn());

      this.rafId = window.requestAnimationFrame(tick);
    };
    this.rafId = window.requestAnimationFrame(tick);
  }

  private applyAudioParameters(): void {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const p = this.telemetry.effectiveParams;

    // Model 74 Synth
    if (this.synthToneFilter) {
      const toneHz = 180 * Math.pow(75, p['synth.tone'] ?? 0.64);
      this.synthToneFilter.frequency.setTargetAtTime(toneHz, t, 0.018);
    }
    if (this.activeVoices.length > 0) {
      const detuneNorm = p['synth.detune'] ?? 0.26;
      const pitchNorm = p['synth.vibrato'] ?? 0.5;
      const spread = 2 + detuneNorm * 32;
      const pitchCents = (pitchNorm - 0.5) * 400;
      for (const v of this.activeVoices) {
        v.osc1.detune.setTargetAtTime(-spread + pitchCents, t, 0.015);
        v.osc2.detune.setTargetAtTime(spread + pitchCents, t, 0.015);
        v.subOsc.detune.setTargetAtTime(pitchCents, t, 0.015);
      }
    }

    // Internal Additional Functions: engage Filter, Gate, or Pan ONLY if assigned to an active LFO
    const filterActive =
      !this.lfoLensBypassed &&
      this.lfos.some((l) => l.enabled && l.internalFunction === 'filter');
    const gateActive =
      !this.lfoLensBypassed &&
      this.lfos.some((l) => l.enabled && l.internalFunction === 'gate');
    const panActive =
      !this.lfoLensBypassed &&
      this.lfos.some((l) => l.enabled && l.internalFunction === 'pan');

    if (this.lensFilter && this.lensDriveShaper) {
      if (!filterActive) {
        this.lensFilter.type = 'lowpass';
        this.lensFilter.frequency.setTargetAtTime(19500, t, 0.025);
        this.lensFilter.Q.setTargetAtTime(0.7, t, 0.025);
        if (this.lastDriveVal !== 0) {
          this.lensDriveShaper.curve = makeDriveCurve(0.005);
          this.lastDriveVal = 0;
        }
      } else {
        this.lensFilter.type = this.filterMode;
        const cutoffNorm = p['lens.filter.cutoff'] ?? 0.62;
        const resNorm = p['lens.filter.resonance'] ?? 0.28;
        const driveNorm = p['lens.filter.drive'] ?? 0.2;
        const cutoffHz = 75 * Math.pow(210, cutoffNorm);
        const qVal = 0.6 + resNorm * 14.5;

        this.lensFilter.frequency.setTargetAtTime(cutoffHz, t, 0.012);
        this.lensFilter.Q.setTargetAtTime(qVal, t, 0.015);
        if (Math.abs(driveNorm - this.lastDriveVal) > 0.03) {
          this.lensDriveShaper.curve = makeDriveCurve(driveNorm);
          this.lastDriveVal = driveNorm;
        }
      }
    }

    if (this.lensGateGain) {
      if (!gateActive) {
        this.lensGateGain.gain.setTargetAtTime(1.0, t, 0.02);
      } else {
        const gateLevel = p['lens.gate.depth'] ?? 0.92;
        const gateFloor = p['lens.gate.floor'] ?? 0.16;
        const gateSlew = 0.004 + (p['lens.gate.smooth'] ?? 0.22) * 0.055;
        const effectiveGain = gateFloor + (1 - gateFloor) * gateLevel;
        this.lensGateGain.gain.setTargetAtTime(Math.max(0.01, effectiveGain), t, gateSlew);
      }
    }

    if (this.lensPanner) {
      if (!panActive) {
        this.lensPanner.pan.setTargetAtTime(0, t, 0.02);
      } else {
        const panNorm = p['lens.pan.position'] ?? 0.5;
        const widthNorm = p['lens.pan.width'] ?? 0.82;
        const panValue = (panNorm - 0.5) * 2 * widthNorm;
        this.lensPanner.pan.setTargetAtTime(Math.max(-1, Math.min(1, panValue)), t, 0.012);
      }
    }

    // RE-77 Tape Echo
    if (
      this.echoDelay &&
      this.echoFeedback &&
      this.echoToneFilter &&
      this.echoDry &&
      this.echoWet
    ) {
      if (this.pluginBypassed['re-77-echo']) {
        this.echoWet.gain.setTargetAtTime(0, t, 0.02);
        this.echoDry.gain.setTargetAtTime(1, t, 0.02);
      } else {
        const delaySec = 0.06 + (p['echo.time'] ?? 0.42) * 0.68;
        const fdbk = Math.min(0.86, (p['echo.feedback'] ?? 0.38) * 0.85);
        const toneHz = 280 * Math.pow(32, p['echo.tone'] ?? 0.55);
        const mix = p['echo.mix'] ?? 0.32;

        this.echoDelay.delayTime.setTargetAtTime(delaySec, t, 0.045);
        this.echoFeedback.gain.setTargetAtTime(fdbk, t, 0.02);
        this.echoToneFilter.frequency.setTargetAtTime(toneHz, t, 0.02);
        this.echoWet.gain.setTargetAtTime(mix * 0.9, t, 0.02);
        this.echoDry.gain.setTargetAtTime(1 - mix * 0.35, t, 0.02);
      }
    }

    // SR-72 Chorus & Reverb
    if (
      this.chorusLfo &&
      this.chorusDepthGain &&
      this.reverbDry &&
      this.reverbWet &&
      this.reverbToneFilter
    ) {
      if (this.pluginBypassed['sr-72-space']) {
        this.chorusDepthGain.gain.setTargetAtTime(0, t, 0.02);
        this.reverbWet.gain.setTargetAtTime(0, t, 0.02);
        this.reverbDry.gain.setTargetAtTime(1, t, 0.02);
      } else {
        const chRate = 0.15 + (p['space.chorusRate'] ?? 0.25) * 4.35;
        const chDepth = (p['space.chorusDepth'] ?? 0.36) * 0.008;
        const verbTone = 400 * Math.pow(24, p['space.reverbTone'] ?? 0.62);
        const verbMix = p['space.reverbMix'] ?? 0.28;

        this.chorusLfo.frequency.setTargetAtTime(chRate, t, 0.03);
        this.chorusDepthGain.gain.setTargetAtTime(chDepth, t, 0.02);
        this.reverbToneFilter.frequency.setTargetAtTime(verbTone, t, 0.02);
        this.reverbWet.gain.setTargetAtTime(verbMix * 0.85, t, 0.02);
        this.reverbDry.gain.setTargetAtTime(1 - verbMix * 0.25, t, 0.02);
      }
    }

    // Optional PH-76 Solid-State Preamp
    if (this.preampShaper && this.preampTiltFilter && this.preampTrim) {
      if (!this.preampInstalled || this.pluginBypassed['ph-76-preamp']) {
        this.preampTiltFilter.gain.setTargetAtTime(0, t, 0.02);
        this.preampTrim.gain.setTargetAtTime(1, t, 0.02);
      } else {
        const sat = p['preamp.gain'] ?? 0.28;
        const tilt = ((p['preamp.tilt'] ?? 0.52) - 0.5) * 12;
        const trim = 0.25 + (p['preamp.output'] ?? 0.78) * 1.1;
        if (Math.abs(sat - this.lastPreampDrive) > 0.03) {
          this.preampShaper.curve = makeDriveCurve(sat * 0.9);
          this.lastPreampDrive = sat;
        }
        this.preampTiltFilter.gain.setTargetAtTime(tilt, t, 0.02);
        this.preampTrim.gain.setTargetAtTime(trim, t, 0.02);
      }
    }
  }

  private updateMeters(): void {
    if (!this.analyserL || !this.analyserR) {
      this.telemetry.vuLeft *= 0.9;
      this.telemetry.vuRight *= 0.9;
      this.telemetry.peakLeft = false;
      this.telemetry.peakRight = false;
      return;
    }

    this.analyserL.getFloatTimeDomainData(this.meterBufferL);
    this.analyserR.getFloatTimeDomainData(this.meterBufferR);

    let sumL = 0;
    let sumR = 0;
    for (let i = 0; i < this.meterBufferL.length; i++) {
      sumL += this.meterBufferL[i] * this.meterBufferL[i];
      sumR += this.meterBufferR[i] * this.meterBufferR[i];
    }
    const rmsL = Math.sqrt(sumL / this.meterBufferL.length);
    const rmsR = Math.sqrt(sumR / this.meterBufferR.length);

    const targetL = Math.min(1.1, Math.pow(rmsL * 3.1, 0.72));
    const targetR = Math.min(1.1, Math.pow(rmsR * 3.1, 0.72));

    this.telemetry.vuLeft +=
      (targetL - this.telemetry.vuLeft) * (targetL > this.telemetry.vuLeft ? 0.35 : 0.12);
    this.telemetry.vuRight +=
      (targetR - this.telemetry.vuRight) * (targetR > this.telemetry.vuRight ? 0.35 : 0.12);
    this.telemetry.peakLeft = this.telemetry.vuLeft > 0.86;
    this.telemetry.peakRight = this.telemetry.vuRight > 0.86;
  }

  public destroy(): void {
    this.stop();
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
    }
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
  }
}

export const audioEngine = new LfoLensAudioEngine();
