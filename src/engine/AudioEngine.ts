import type { CrossModRouting, LfoSlot, LiveTelemetry, PlayPattern } from '../types/plugin';
import { evaluateMorphedWaveform, SYNC_DIVISIONS_MAP } from './waveforms';
import { createDefaultParams } from '../data/stripPlugins';
import { CHORD_PROGRESSION, normToFadeSec, normToSynthToneHz } from './dspCurves';
import { applyLfoDirection } from '../utils/lfo';
import { clamp, normalizePhaseOffset, wrap01 } from '../utils/math';
import {
  isNativeJuceHost,
  nativeSendModFrame,
  type NativeModFrame,
} from '../bridge/nativeBridge';

function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

interface ActiveVoice {
  osc1: OscillatorNode;
  osc2: OscillatorNode;
  subOsc: OscillatorNode;
  osc2Gain: GainNode;
  subGain: GainNode;
  voiceGain: GainNode;
  cleanupTimerId?: number;
}

interface HumanizeDriftState {
  rateCurrent: number;
  rateTarget: number;
  rateTimer: number;
  depthCurrent: number;
  depthTarget: number;
  depthTimer: number;
  syncPhaseOffset: number;
  flutterPhaseA: number;
  flutterPhaseB: number;
}

/**
 * Evaluates a Serum 2-style Delay + Rise fade-in multiplier (0..1) at elapsed seconds since trigger.
 * - delayNorm 0..1 maps to 0s .. 4.0s (holds output at 0 until delay elapses)
 * - riseNorm  0..1 maps to 0s .. 4.0s (ramps output smoothly from 0 to 1 after delay)
 */
export function evaluateDelayRiseEnvelope(
  elapsedSec: number,
  delayNorm: number,
  riseNorm: number
): number {
  const delaySec = normToFadeSec(delayNorm);
  const riseSec = normToFadeSec(riseNorm);

  if (delaySec > 0 && elapsedSec < delaySec) {
    return 0;
  }
  if (riseSec <= 0.0005) {
    return 1;
  }
  return clamp((elapsedSec - delaySec) / riseSec, 0, 1);
}

/**
 * Core 6-channel MIDI FX LFO modulation engine with zero-allocation 60fps evaluation.
 * In native AU/VST3 builds, streams MIDI CC modulation lock-free to JUCE without creating an AudioContext.
 * In browser preview mode, lazily spins up a lightweight demonstration synth + tape echo when auditioned.
 */
export class LfoLensAudioEngine {
  private ctx: AudioContext | null = null;
  private isPlaying = false;
  private bpm = 108;
  private dawBeatPos = 0;
  private transportBeatPos = 0;
  private transportSecPos = 0;
  private pattern: PlayPattern = 'chords';
  private modDepthMultiplier = 1.0;
  private lfoLensBypassed = false;

  private baseParams: Record<string, number> = createDefaultParams();
  private nonInternalParamKeys: string[] = [];
  private lfos: LfoSlot[] = [];
  private lfosById: Array<LfoSlot | undefined> = new Array(7);
  private crossMod: CrossModRouting = {
    enabled: false,
    sourceLfoId: 1,
    targetLfoId: 2,
    targetParam: 'rate',
    rateAmount: 0.55,
    depthAmount: 0.45,
  };

  // Lightweight browser-preview-only Demo Target Synth nodes (never allocated in native DAW mode)
  private synthBus: GainNode | null = null;
  private synthToneFilter: BiquadFilterNode | null = null;
  private echoDry: GainNode | null = null;
  private echoWet: GainNode | null = null;

  // Demo Synth Voices & Sequencer
  private activeVoices: ActiveVoice[] = [];
  private voiceTimers = new Set<number>();
  private seqTimer: number | null = null;
  private stepIndex = 0;
  private chordIndex = 0;

  // Pre-allocated 60fps LFO modulation scratch buffers (zero per-frame heap allocations)
  private rafId: number | null = null;
  private lastTickTime = 0;
  private lfoContinuousPhase: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 };
  private lfoSmoothedOut: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 };
  private lfoEnvStartMs: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 };
  private lfoHumanizeState: Record<number, HumanizeDriftState> = {};
  private lfoFrozenLatch: Record<
    number,
    {
      output: number;
      rawEnveloped: number;
      phase: number;
      cycle: number;
      envLevel: number;
      depthFactor: number;
    } | null
  > = { 1: null, 2: null, 3: null, 4: null, 5: null, 6: null };
  private modSumsA: Record<string, number> = {};
  private modSumsB: Record<string, number> = {};
  private activeModSums: Record<string, number> = this.modSumsA;
  private lastModSums: Record<string, number> = this.modSumsB;
  private rawEnvelopedScratch = new Float64Array(7);
  private depthFactorsScratch = new Float64Array(7);

  // Native JUCE 8 host bridge state (zero-allocation per-frame buffers)
  private nativeHost = isNativeJuceHost();
  private stripCcTargetMap = new Map<string, { channel: number; cc: number }>();
  private nativeMidiTargetPool: Array<{ channel: number; cc: number; value: number }> = Array.from(
    { length: 12 },
    () => ({ channel: 1, cc: 74, value: 0.5 })
  );
  private nativeModFrame: NativeModFrame = {
    midiTargets: [],
  };
  private nativeCurrentCcIds = new Set<string>();
  private nativePrevCcIds = new Set<string>();
  private previewCcBindings: Array<{ targetParamId: string; ccParamId: string }> = [];

  public telemetry: LiveTelemetry = {
    lfoOutputs: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 },
    lfoPhases: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 },
    lfoCycles: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 },
    lfoEnvLevels: { 1: 1, 2: 1, 3: 1, 4: 1, 5: 1, 6: 1 },
    lfoHumanizeDepthFactor: { 1: 1, 2: 1, 3: 1, 4: 1, 5: 1, 6: 1 },
    lfoHumanizeRateFactor: { 1: 1, 2: 1, 3: 1, 4: 1, 5: 1, 6: 1 },
    lfoCrossModRateFactor: { 1: 1, 2: 1, 3: 1, 4: 1, 5: 1, 6: 1 },
    lfoCrossModDepthFactor: { 1: 1, 2: 1, 3: 1, 4: 1, 5: 1, 6: 1 },
    effectiveParams: { ...this.baseParams },
    isPlaying: false,
  };

  private listeners = new Set<() => void>();

  constructor() {
    this.rebuildParamKeys();
    const now = performance.now();
    for (let i = 1; i <= 6; i++) {
      this.lfoEnvStartMs[i] = now;
      this.lfoHumanizeState[i] = {
        rateCurrent: 0,
        rateTarget: 0,
        rateTimer: 0.25 + i * 0.13,
        depthCurrent: 0,
        depthTarget: 0,
        depthTimer: 0.35 + i * 0.17,
        syncPhaseOffset: 0,
        flutterPhaseA: i * 1.37,
        flutterPhaseB: i * 2.91,
      };
    }
    this.startAnimationLoop();
  }

  private rebuildParamKeys(): void {
    this.nonInternalParamKeys = Object.keys(this.baseParams).filter(
      (k) => !k.endsWith('.morph') && !k.endsWith('.xfade')
    );
  }

  /** Subscribes a lightweight DOM/canvas callback to the 60fps modulation tick. */
  public subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Syncs the 6 LFO channel configurations and updates any frozen sample-and-hold latches. */
  public setLfos(lfos: LfoSlot[]): void {
    this.lfosById.fill(undefined);
    for (let i = 0; i < lfos.length; i++) {
      const lfo = lfos[i];
      this.lfosById[lfo.id] = lfo;
      if (lfo.frozen) {
        if (!this.lfoFrozenLatch[lfo.id]) {
          const curOut = this.telemetry.lfoOutputs[lfo.id] ?? 0;
          const curEnv = this.telemetry.lfoEnvLevels[lfo.id] ?? 1;
          const rawEnv =
            this.lfoSmoothedOut[lfo.id] !== undefined
              ? this.lfoSmoothedOut[lfo.id] * curEnv
              : curOut;
          this.lfoFrozenLatch[lfo.id] = {
            output: curOut,
            rawEnveloped: rawEnv,
            phase: this.telemetry.lfoPhases[lfo.id] ?? 0,
            cycle: this.telemetry.lfoCycles[lfo.id] ?? 0,
            envLevel: curEnv,
            depthFactor: this.telemetry.lfoHumanizeDepthFactor[lfo.id] ?? 1,
          };
        }
      } else {
        this.lfoFrozenLatch[lfo.id] = null;
      }
    }
    this.lfos = lfos;
  }

  /** Updates the Cross-Modulation (FM Rate / AM Depth) routing state. */
  public setCrossMod(crossMod: CrossModRouting): void {
    this.crossMod = { ...crossMod };
  }

  /** Replaces the base resting values for active strip targets and preview controls. */
  public setBaseParams(params: Record<string, number>): void {
    this.baseParams = { ...params };
    this.rebuildParamKeys();
  }

  /** Updates a single resting parameter value immediately. */
  public setParam(id: string, value: number): void {
    const isNew = !(id in this.baseParams);
    this.baseParams[id] = clamp(value, 0, 1);
    if (isNew && !id.endsWith('.morph') && !id.endsWith('.xfade')) {
      this.nonInternalParamKeys.push(id);
    }
  }

  /** Sets the active host or preview BPM used for tempo-synced LFO divisions. */
  public setBpm(bpm: number): void {
    this.bpm = clamp(bpm, 40, 240);
    if (this.isPlaying) {
      this.restartSequencer();
    }
  }

  /** Sets the global proportional modulation depth multiplier (0..2). */
  public setModDepthMultiplier(multiplier: number): void {
    this.modDepthMultiplier = clamp(multiplier, 0, 2);
  }

  /** Selects the browser-preview demonstration synth audition pattern. */
  public setPattern(pattern: PlayPattern): void {
    this.pattern = pattern;
    if (this.isPlaying) {
      this.stopAllVoices();
      this.restartSequencer();
    }
  }

  /** Toggles global LFO modulation bypass. */
  public setLfoLensBypass(bypassed: boolean): void {
    this.lfoLensBypassed = bypassed;
  }

  /** Registers external MIDI CC target mappings for native AU/VST3 MIDI output. */
  public setStripCcTargets(
    targets: Array<{ id: string; channel: number; cc: number }>
  ): void {
    this.stripCcTargetMap.clear();
    for (let i = 0; i < targets.length; i++) {
      const t = targets[i];
      this.stripCcTargetMap.set(t.id, { channel: t.channel, cc: t.cc });
    }
  }

  /** Links browser-preview Example Target Synth parameters to learned external MIDI CC IDs. */
  public setPreviewCcBindings(
    bindings: Array<{ targetParamId: string; ccParamId: string }>
  ): void {
    this.previewCcBindings = bindings;
  }

  /** Retriggers the Delay + Rise fade-in envelope for a single LFO or all retrigger-enabled LFOs. */
  public triggerLfoEnvelope(lfoId?: number): void {
    const now = performance.now();
    if (lfoId !== undefined) {
      this.lfoEnvStartMs[lfoId] = now;
      this.lfoContinuousPhase[lfoId] = 0;
      return;
    }
    for (let i = 0; i < this.lfos.length; i++) {
      const lfo = this.lfos[i];
      if (lfo.envRetrig) {
        this.lfoEnvStartMs[lfo.id] = now;
      }
    }
  }

  /** Lazily initializes the lightweight browser-preview synth audio graph on first audition click. */
  private ensurePreviewAudioContext(): AudioContext {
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
    this.synthToneFilter.Q.value = 1.4;

    // Lightweight tape echo for the Example Synth's Echo Mix knob
    const echoOutput = ctx.createGain();
    this.echoDry = ctx.createGain();
    this.echoWet = ctx.createGain();
    const echoDelay = ctx.createDelay(1.0);
    echoDelay.delayTime.value = 0.34;
    const echoFeedback = ctx.createGain();
    echoFeedback.gain.value = 0.36;
    const echoToneFilter = ctx.createBiquadFilter();
    echoToneFilter.type = 'lowpass';
    echoToneFilter.frequency.value = 2200;

    const masterGain = ctx.createGain();
    masterGain.gain.value = 0.44;

    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -6;
    limiter.knee.value = 12;
    limiter.ratio.value = 8;
    limiter.attack.value = 0.005;
    limiter.release.value = 0.12;

    this.synthBus.connect(this.synthToneFilter);
    this.synthToneFilter.connect(this.echoDry);
    this.echoDry.connect(echoOutput);

    this.synthToneFilter.connect(echoDelay);
    echoDelay.connect(echoToneFilter);
    echoToneFilter.connect(echoFeedback);
    echoFeedback.connect(echoDelay);
    echoToneFilter.connect(this.echoWet);
    this.echoWet.connect(echoOutput);

    echoOutput.connect(masterGain);
    masterGain.connect(limiter);
    limiter.connect(ctx.destination);

    return ctx;
  }

  /** Toggles browser-preview Example Target Synth audio playback. */
  public async togglePlay(): Promise<boolean> {
    if (this.isPlaying) {
      this.stop();
      return false;
    }
    await this.start();
    return true;
  }

  /** Starts browser-preview Example Target Synth playback and locks phase-locked LFOs to Bar 1. */
  public async start(): Promise<void> {
    const ctx = this.ensurePreviewAudioContext();
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }
    const now = performance.now();
    this.dawBeatPos = 0;
    this.transportBeatPos = 0;
    this.transportSecPos = 0;
    this.chordIndex = 0;
    this.stepIndex = 0;

    for (let i = 0; i < this.lfos.length; i++) {
      const lfo = this.lfos[i];
      if (lfo.phaseLock) {
        this.lfoContinuousPhase[lfo.id] = 0;
        this.lfoEnvStartMs[lfo.id] = now;
        const drift = this.lfoHumanizeState[lfo.id];
        if (drift) {
          drift.syncPhaseOffset = 0;
        }
        const phaseOffset = normalizePhaseOffset(lfo.phase);
        const startWave = evaluateMorphedWaveform(lfo, phaseOffset, 0, lfo.morph);
        this.lfoSmoothedOut[lfo.id] = startWave;
        this.telemetry.lfoPhases[lfo.id] = 0;
        this.telemetry.lfoCycles[lfo.id] = 0;
      }
    }

    this.isPlaying = true;
    this.telemetry.isPlaying = true;
    this.restartSequencer();
  }

  /** Stops preview synth playback and releases all active oscillator voices. */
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
      this.triggerChord(CHORD_PROGRESSION[0].notes, 0);
      return;
    }

    if (this.pattern === 'chords') {
      const fireChord = () => {
        const chord = CHORD_PROGRESSION[this.chordIndex % CHORD_PROGRESSION.length];
        this.chordIndex++;
        this.triggerLfoEnvelope();
        this.triggerChord(chord.notes, (beatMs * 3.85) / 1000 + 0.25);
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
        this.triggerNote(note, (beatMs * 0.45) / 1000);
        this.stepIndex++;
      };
      fireArp();
      this.seqTimer = window.setInterval(fireArp, beatMs * 0.5);
    }
  }

  private triggerChord(notes: number[], holdSeconds: number): void {
    this.stopAllVoices();
    for (let i = 0; i < notes.length; i++) {
      this.triggerNote(notes[i], holdSeconds);
    }
  }

  private disconnectVoice(v: ActiveVoice): void {
    try {
      v.osc1.disconnect();
      v.osc2.disconnect();
      v.subOsc.disconnect();
      v.osc2Gain.disconnect();
      v.subGain.disconnect();
      v.voiceGain.disconnect();
    } catch {
      // Already disconnected
    }
  }

  private triggerNote(midi: number, holdSeconds: number): void {
    if (!this.ctx || !this.synthBus) return;

    const now = this.ctx.currentTime;
    const baseFreq = midiToFreq(midi);
    const detuneNorm = this.telemetry.effectiveParams['synth.detune'] ?? 0.26;
    const subNorm = this.telemetry.effectiveParams['synth.sub'] ?? 0.35;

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
    osc1.detune.setValueAtTime(-spread, now);
    osc2.detune.setValueAtTime(spread, now);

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

    const voice: ActiveVoice = { osc1, osc2, subOsc, osc2Gain, subGain, voiceGain };
    this.activeVoices.push(voice);

    if (holdSeconds > 0) {
      const release = 0.55;
      voiceGain.gain.setValueAtTime(0.22, now + holdSeconds);
      voiceGain.gain.exponentialRampToValueAtTime(0.0001, now + holdSeconds + release);
      const stopAt = now + holdSeconds + release + 0.03;
      osc1.stop(stopAt);
      osc2.stop(stopAt);
      subOsc.stop(stopAt);
      const timerId = window.setTimeout(() => {
        this.voiceTimers.delete(timerId);
        const idx = this.activeVoices.indexOf(voice);
        if (idx >= 0) this.activeVoices.splice(idx, 1);
        this.disconnectVoice(voice);
      }, (holdSeconds + release + 0.1) * 1000);
      voice.cleanupTimerId = timerId;
      this.voiceTimers.add(timerId);
    }
  }

  private stopAllVoices(): void {
    this.voiceTimers.forEach((id) => window.clearTimeout(id));
    this.voiceTimers.clear();

    if (!this.ctx || this.activeVoices.length === 0) {
      this.activeVoices.length = 0;
      return;
    }
    const now = this.ctx.currentTime;
    const old = this.activeVoices;
    this.activeVoices = [];
    for (let i = 0; i < old.length; i++) {
      const v = old[i];
      try {
        v.voiceGain.gain.cancelScheduledValues(now);
        v.voiceGain.gain.setTargetAtTime(0.0001, now, 0.025);
        v.osc1.stop(now + 0.12);
        v.osc2.stop(now + 0.12);
        v.subOsc.stop(now + 0.12);
      } catch {
        // Already stopped
      }
      const discTimer = window.setTimeout(() => {
        this.voiceTimers.delete(discTimer);
        this.disconnectVoice(v);
      }, 150);
      this.voiceTimers.add(discTimer);
    }
  }

  private startAnimationLoop(): void {
    this.lastTickTime = performance.now();
    const tick = (now: number) => {
      const dt = clamp((now - this.lastTickTime) / 1000, 0.001, 0.05);
      this.lastTickTime = now;

      const beatDelta = dt * (this.bpm / 60);
      this.dawBeatPos += beatDelta;
      if (this.isPlaying) {
        this.transportBeatPos += beatDelta;
        this.transportSecPos += dt;
      }

      // Reuse pre-allocated scratch map (zero per-frame allocations)
      const modSums = this.activeModSums;
      for (const k in modSums) {
        modSums[k] = 0;
      }
      const rawEnveloped = this.rawEnvelopedScratch;
      const depthFactors = this.depthFactorsScratch;
      const lfos = this.lfos;
      const lfoCount = lfos.length;

      // Pass 1: Evaluate each LFO channel's oscillator, direction, smoothing & Delay+Rise envelope
      for (let i = 0; i < lfoCount; i++) {
        const lfo = lfos[i];
        const lfoId = lfo.id;

        let drift = this.lfoHumanizeState[lfoId];
        if (!drift) {
          drift = {
            rateCurrent: 0,
            rateTarget: 0,
            rateTimer: 0.3,
            depthCurrent: 0,
            depthTarget: 0,
            depthTimer: 0.4,
            syncPhaseOffset: 0,
            flutterPhaseA: lfoId * 1.37,
            flutterPhaseB: lfoId * 2.91,
          };
          this.lfoHumanizeState[lfoId] = drift;
        }

        const frozenLatch = lfo.frozen ? this.lfoFrozenLatch[lfoId] : null;
        if (frozenLatch) {
          this.telemetry.lfoHumanizeRateFactor[lfoId] = 1;
          this.telemetry.lfoHumanizeDepthFactor[lfoId] = frozenLatch.depthFactor;
          depthFactors[lfoId] = frozenLatch.depthFactor;
          this.telemetry.lfoPhases[lfoId] = frozenLatch.phase;
          this.telemetry.lfoCycles[lfoId] = frozenLatch.cycle;
          this.telemetry.lfoEnvLevels[lfoId] = frozenLatch.envLevel;
          rawEnveloped[lfoId] = frozenLatch.rawEnveloped;
          continue;
        }

        let rateFactor = 1.0;
        let depthFactor = 1.0;

        if (lfo.humanize && !this.lfoLensBypassed) {
          drift.rateTimer -= dt;
          if (drift.rateTimer <= 0) {
            drift.rateTarget = (Math.random() * 2 - 1) * 0.065;
            drift.rateTimer = 0.24 + Math.random() * 0.62;
          }
          drift.depthTimer -= dt;
          if (drift.depthTimer <= 0) {
            drift.depthTarget = (Math.random() * 2 - 1) * 0.11;
            drift.depthTimer = 0.22 + Math.random() * 0.58;
          }

          const rateSlew = Math.min(1, dt * 3.8);
          const depthSlew = Math.min(1, dt * 4.2);
          drift.rateCurrent += (drift.rateTarget - drift.rateCurrent) * rateSlew;
          drift.depthCurrent += (drift.depthTarget - drift.depthCurrent) * depthSlew;

          drift.flutterPhaseA += dt * (2.3 + lfoId * 0.37);
          drift.flutterPhaseB += dt * (4.1 + lfoId * 0.29);
          const rateFlutter = Math.sin(drift.flutterPhaseA) * 0.018;
          const depthFlutter = Math.sin(drift.flutterPhaseB) * 0.028;

          rateFactor = clamp(1 + drift.rateCurrent + rateFlutter, 0.88, 1.12);
          depthFactor = clamp(1 + drift.depthCurrent + depthFlutter, 0.84, 1.16);
        } else {
          const relax = Math.min(1, dt * 7.5);
          drift.rateCurrent += (0 - drift.rateCurrent) * relax;
          drift.depthCurrent += (0 - drift.depthCurrent) * relax;
          drift.syncPhaseOffset += (0 - drift.syncPhaseOffset) * relax;
        }

        this.telemetry.lfoHumanizeRateFactor[lfoId] = rateFactor;
        this.telemetry.lfoHumanizeDepthFactor[lfoId] = depthFactor;

        // Cross-Modulation (FM Rate / AM Depth)
        let xmodRateFactor = 1.0;
        let xmodDepthFactor = 1.0;
        const xmod = this.crossMod;
        if (
          xmod.enabled &&
          !this.lfoLensBypassed &&
          xmod.targetLfoId === lfoId &&
          xmod.sourceLfoId !== lfoId
        ) {
          const srcSlot = this.lfosById[xmod.sourceLfoId];
          if (srcSlot && srcSlot.enabled) {
            const rawSrc =
              xmod.sourceLfoId < lfoId
                ? rawEnveloped[xmod.sourceLfoId]
                : (this.telemetry.lfoOutputs[xmod.sourceLfoId] ?? 0);
            const srcSignal = clamp(rawSrc, -1, 1);
            if (xmod.targetParam === 'rate' || xmod.targetParam === 'both') {
              xmodRateFactor = clamp(Math.pow(8, srcSignal * xmod.rateAmount), 0.125, 8.0);
            }
            if (xmod.targetParam === 'depth' || xmod.targetParam === 'both') {
              xmodDepthFactor = clamp(1 + srcSignal * xmod.depthAmount, -1.5, 2.0);
            }
          }
        }
        this.telemetry.lfoCrossModRateFactor[lfoId] = xmodRateFactor;
        this.telemetry.lfoCrossModDepthFactor[lfoId] = xmodDepthFactor;
        depthFactors[lfoId] = depthFactor * xmodDepthFactor;

        const divBeats = SYNC_DIVISIONS_MAP[lfo.syncDivision] ?? 1;
        const hasRateCrossMod = Math.abs(xmodRateFactor - 1.0) > 0.0005;
        let nextCont: number;
        if (hasRateCrossMod) {
          const baseHz = lfo.syncMode ? this.bpm / 60 / divBeats : lfo.rateHz;
          nextCont = (this.lfoContinuousPhase[lfoId] ?? 0) + dt * baseHz * rateFactor * xmodRateFactor;
        } else if (lfo.phaseLock) {
          if (lfo.syncMode) {
            const nominalHz = this.bpm / 60 / divBeats;
            if (lfo.humanize && !this.lfoLensBypassed) {
              const phaseDelta = dt * nominalHz * (rateFactor - 1);
              drift.syncPhaseOffset = clamp(
                (drift.syncPhaseOffset + phaseDelta) * Math.max(0, 1 - dt * 1.15),
                -0.065,
                0.065
              );
            }
            const refBeats = this.isPlaying ? this.transportBeatPos : this.dawBeatPos;
            nextCont = refBeats / divBeats + drift.syncPhaseOffset;
          } else if (this.isPlaying) {
            if (lfo.humanize && !this.lfoLensBypassed) {
              const phaseDelta = dt * lfo.rateHz * (rateFactor - 1);
              drift.syncPhaseOffset = clamp(
                (drift.syncPhaseOffset + phaseDelta) * Math.max(0, 1 - dt * 1.15),
                -0.065,
                0.065
              );
            }
            nextCont = this.transportSecPos * lfo.rateHz + drift.syncPhaseOffset;
          } else {
            nextCont = (this.lfoContinuousPhase[lfoId] ?? 0) + dt * lfo.rateHz * rateFactor;
          }
        } else if (lfo.syncMode) {
          nextCont = (this.lfoContinuousPhase[lfoId] ?? 0) + dt * (this.bpm / 60 / divBeats) * rateFactor;
        } else {
          nextCont = (this.lfoContinuousPhase[lfoId] ?? 0) + dt * lfo.rateHz * rateFactor;
        }
        this.lfoContinuousPhase[lfoId] = nextCont;

        const cycleIdx = Math.floor(nextCont);
        const phaseOffset = normalizePhaseOffset(lfo.phase);
        const rawPhase = wrap01(nextCont);
        const playPhase = applyLfoDirection(rawPhase, cycleIdx, lfo.direction ?? 'forward');
        this.telemetry.lfoPhases[lfoId] = playPhase;
        this.telemetry.lfoCycles[lfoId] = cycleIdx;

        const morphParamId = `lfo.${lfoId}.morph`;
        const morphDelta = this.lastModSums[morphParamId] ?? 0;
        const effectiveMorph = clamp(lfo.morph + morphDelta, 0, 1);
        this.telemetry.effectiveParams[morphParamId] = effectiveMorph;

        const rawWave = evaluateMorphedWaveform(
          lfo,
          playPhase + phaseOffset,
          cycleIdx,
          effectiveMorph
        );

        const smoothCoeff =
          lfo.smooth <= 0.01 ? 1 : Math.min(1, dt * (1.5 + (1 - lfo.smooth) * 32));
        const prevSmoothed = this.lfoSmoothedOut[lfoId] ?? rawWave;
        const smoothed = prevSmoothed + (rawWave - prevSmoothed) * smoothCoeff;
        this.lfoSmoothedOut[lfoId] = smoothed;

        const elapsedEnvSec = Math.max(0, (now - (this.lfoEnvStartMs[lfoId] ?? now)) / 1000);
        const envLevel = evaluateDelayRiseEnvelope(
          elapsedEnvSec,
          lfo.delay ?? 0,
          lfo.rise ?? 0
        );
        this.telemetry.lfoEnvLevels[lfoId] = envLevel;

        rawEnveloped[lfoId] = smoothed * envLevel;
      }

      // Pass 2: Apply two-channel LFO crossfade blending (LFO A <-> LFO B) and route to targets
      for (let i = 0; i < lfoCount; i++) {
        const lfo = lfos[i];
        const lfoId = lfo.id;
        const primaryOut = rawEnveloped[lfoId];
        const xfadeParamId = `lfo.${lfoId}.xfade`;
        const xfadeDelta = this.lastModSums[xfadeParamId] ?? 0;
        const effectiveXfade = clamp(lfo.crossfadeAmount + xfadeDelta, 0, 1);
        this.telemetry.effectiveParams[xfadeParamId] = effectiveXfade;

        const frozenLatch = lfo.frozen ? this.lfoFrozenLatch[lfoId] : null;
        let blendedOut: number;
        if (frozenLatch) {
          blendedOut = frozenLatch.output;
        } else {
          blendedOut = primaryOut;
          if (
            lfo.crossfadeSourceId !== null &&
            lfo.crossfadeSourceId !== lfoId &&
            effectiveXfade > 0.0005
          ) {
            const sourceOut = rawEnveloped[lfo.crossfadeSourceId];
            blendedOut = primaryOut * (1 - effectiveXfade) + sourceOut * effectiveXfade;
          }
        }

        this.telemetry.lfoOutputs[lfoId] = blendedOut;

        if (lfo.enabled && !this.lfoLensBypassed && lfo.targetParamId) {
          const shaped = lfo.bipolar ? blendedOut * 0.5 : (blendedOut + 1) * 0.5;
          const contribution =
            shaped * lfo.depth * depthFactors[lfoId] * this.modDepthMultiplier;
          modSums[lfo.targetParamId] = (modSums[lfo.targetParamId] ?? 0) + contribution;
        }
      }

      // Double-buffer swap so previous frame's modSums stays intact with zero heap allocation
      const prevBuf = this.lastModSums;
      this.lastModSums = modSums;
      this.activeModSums = prevBuf;

      const keys = this.nonInternalParamKeys;
      for (let i = 0; i < keys.length; i++) {
        const paramId = keys[i];
        const base = this.baseParams[paramId];
        const delta = modSums[paramId] ?? 0;
        this.telemetry.effectiveParams[paramId] = clamp(base + delta, 0, 1);
      }

      // Forward active external MIDI CC LFO deltas to learned Demo Target Synth knobs in browser preview
      if (!this.nativeHost && this.previewCcBindings.length > 0) {
        for (let i = 0; i < this.previewCcBindings.length; i++) {
          const binding = this.previewCcBindings[i];
          const ccDelta = modSums[binding.ccParamId];
          if (ccDelta !== undefined && Math.abs(ccDelta) > 0.0001) {
            const synthBase = this.baseParams[binding.targetParamId] ?? 0.5;
            this.telemetry.effectiveParams[binding.targetParamId] = clamp(
              synthBase + ccDelta,
              0,
              1
            );
          }
        }
      }

      if (this.nativeHost) {
        this.pushNativeModFrame();
      } else if (this.ctx) {
        this.applyPreviewSynthParameters();
      }

      this.listeners.forEach((fn) => fn());
      this.rafId = window.requestAnimationFrame(tick);
    };
    this.rafId = window.requestAnimationFrame(tick);
  }

  /**
   * Packs active outgoing MIDI CC target values into the pre-allocated native bridge frame
   * and skips idle IPC transmissions when no MIDI CC targets are active or resetting.
   */
  private pushNativeModFrame(): void {
    const p = this.telemetry.effectiveParams;
    const frame = this.nativeModFrame;
    const midiList = frame.midiTargets;
    midiList.length = 0;

    const currentIds = this.nativeCurrentCcIds;
    currentIds.clear();

    if (!this.lfoLensBypassed) {
      for (let i = 0; i < this.lfos.length; i++) {
        const lfo = this.lfos[i];
        const targetId = lfo.targetParamId;
        if (!lfo.enabled || !targetId || !targetId.startsWith('cc.') || currentIds.has(targetId)) {
          continue;
        }
        const cfg = this.stripCcTargetMap.get(targetId);
        if (!cfg) continue;

        let dup = false;
        for (let j = 0; j < midiList.length; j++) {
          if (midiList[j].channel === cfg.channel && midiList[j].cc === cfg.cc) {
            dup = true;
            break;
          }
        }
        if (dup) continue;

        currentIds.add(targetId);
        const val = p[targetId] ?? this.baseParams[targetId] ?? 0.5;

        let slot = this.nativeMidiTargetPool[midiList.length];
        if (!slot) {
          slot = { channel: cfg.channel, cc: cfg.cc, value: val };
          this.nativeMidiTargetPool.push(slot);
        } else {
          slot.channel = cfg.channel;
          slot.cc = cfg.cc;
          slot.value = val;
        }
        midiList.push(slot);
      }
    }

    const hadPrev = this.nativePrevCcIds.size > 0;
    if (hadPrev) {
      this.nativePrevCcIds.forEach((prevId) => {
        if (currentIds.has(prevId)) return;
        const cfg = this.stripCcTargetMap.get(prevId);
        if (!cfg) return;
        for (let j = 0; j < midiList.length; j++) {
          if (midiList[j].channel === cfg.channel && midiList[j].cc === cfg.cc) {
            return;
          }
        }
        const baseVal = this.baseParams[prevId] ?? 0.5;
        let slot = this.nativeMidiTargetPool[midiList.length];
        if (!slot) {
          slot = { channel: cfg.channel, cc: cfg.cc, value: baseVal };
          this.nativeMidiTargetPool.push(slot);
        } else {
          slot.channel = cfg.channel;
          slot.cc = cfg.cc;
          slot.value = baseVal;
        }
        midiList.push(slot);
      });
    }

    const tmp = this.nativePrevCcIds;
    this.nativePrevCcIds = currentIds;
    this.nativeCurrentCcIds = tmp;

    // Avoid sending empty IPC messages at 60fps when no targets are being modulated or cleared
    if (midiList.length > 0 || hadPrev) {
      nativeSendModFrame(frame);
    }
  }

  /** Applies modulated Example Target Synth parameters (Cutoff, Detune, Sub, Echo Mix) in preview mode. */
  private applyPreviewSynthParameters(): void {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const p = this.telemetry.effectiveParams;

    if (this.synthToneFilter) {
      const toneHz = normToSynthToneHz(p['synth.tone'] ?? 0.64);
      this.synthToneFilter.frequency.setTargetAtTime(toneHz, t, 0.018);
    }
    if (this.activeVoices.length > 0) {
      const detuneNorm = p['synth.detune'] ?? 0.26;
      const subNorm = p['synth.sub'] ?? 0.35;
      const spread = 2 + detuneNorm * 32;
      for (let i = 0; i < this.activeVoices.length; i++) {
        const v = this.activeVoices[i];
        v.osc1.detune.setTargetAtTime(-spread, t, 0.015);
        v.osc2.detune.setTargetAtTime(spread, t, 0.015);
        v.subGain.gain.setTargetAtTime(subNorm * 0.55, t, 0.02);
      }
    }
    if (this.echoWet && this.echoDry) {
      const mix = p['echo.mix'] ?? 0.32;
      this.echoWet.gain.setTargetAtTime(mix * 0.9, t, 0.02);
      this.echoDry.gain.setTargetAtTime(1 - mix * 0.35, t, 0.02);
    }
  }

  /** Releases timers, animation frames, and optional preview AudioContext resources. */
  public destroy(): void {
    this.stop();
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
  }
}

export const audioEngine = new LfoLensAudioEngine();
