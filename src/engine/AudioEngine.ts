import type {
  CrossModRouting,
  FilterMode,
  LfoSlot,
  LiveTelemetry,
  PlayPattern,
} from '../types/plugin';
import { evaluateMorphedWaveform, SYNC_DIVISIONS_MAP } from './waveforms';
import { createDefaultParams } from '../data/stripPlugins';
import {
  CHORD_PROGRESSION,
  normToChorusRateHz,
  normToDelaySec,
  normToEchoDelaySec,
  normToEchoToneHz,
  normToFilterCutoffHz,
  normToReverbToneHz,
  normToRiseSec,
  normToSynthToneHz,
} from './dspCurves';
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

const DRIVE_CURVE_SAMPLES = 512;
const DRIVE_CURVE_CACHE = new Map<number, Float32Array<ArrayBuffer>>();

/**
 * Returns a cached WaveShaper curve quantized to 0.02 increments (max 51 buffers)
 * to eliminate repeated 2 KB Float32Array allocations when LFOs modulate Drive.
 */
function getDriveCurve(amount: number): Float32Array<ArrayBuffer> {
  const bucket = Math.round(clamp(amount, 0, 1) * 50);
  let curve = DRIVE_CURVE_CACHE.get(bucket);
  if (curve) return curve;

  const quantizedAmt = Math.max(0.005, bucket / 50);
  const k = Math.max(0.01, quantizedAmt * 28);
  curve = new Float32Array(new ArrayBuffer(DRIVE_CURVE_SAMPLES * 4));
  for (let i = 0; i < DRIVE_CURVE_SAMPLES; i++) {
    const x = (i * 2) / DRIVE_CURVE_SAMPLES - 1;
    curve[i] = ((3 + k) * x * 20 * (Math.PI / 180)) / (Math.PI + k * Math.abs(x));
  }
  DRIVE_CURVE_CACHE.set(bucket, curve);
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
  osc2Gain: GainNode;
  subGain: GainNode;
  voiceGain: GainNode;
  baseFreq: number;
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

export interface TimeDomainScopeMeta {
  active: boolean;
  sampleRate: number;
  peakDb: number;
  rmsDb: number;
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
  const delaySec = normToDelaySec(delayNorm);
  const riseSec = normToRiseSec(riseNorm);

  if (delaySec > 0 && elapsedSec < delaySec) {
    return 0;
  }
  if (riseSec <= 0.0005) {
    return 1;
  }
  const riseElapsed = elapsedSec - delaySec;
  return clamp(riseElapsed / riseSec, 0, 1);
}

export class LfoLensAudioEngine {
  private ctx: AudioContext | null = null;
  private isPlaying = false;
  private bpm = 108; // Host DAW Tempo
  private dawBeatPos = 0; // Continuous visual preview beat clock when transport is idle
  private transportBeatPos = 0; // Global DAW transport beat position (0 at Bar 1 Beat 1 on playback start)
  private transportSecPos = 0; // Global DAW transport elapsed seconds (0 at playback start)
  private pattern: PlayPattern = 'chords';
  private filterMode: FilterMode = 'lowpass';
  private masterVolume = 0.78;
  private wetDryMix = 1.0; // 0 = 100% Dry, 1 = 100% Wet
  private modDepthMultiplier = 1.0; // 0..2 global proportional modulation intensity scalar
  private lfoLensBypassed = false;
  private pluginBypassed: Record<string, boolean> = {};
  private preampInstalled = false;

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
  private scopeAnalyserL: AnalyserNode | null = null;
  private scopeAnalyserR: AnalyserNode | null = null;
  private spectrumAnalyser: AnalyserNode | null = null;
  private meterBufferL = new Float32Array(256);
  private meterBufferR = new Float32Array(256);
  private spectrumBuffer = new Uint8Array(512);

  // Cached logarithmic FFT spectrum band tables (avoids 56 Math.pow/frame)
  private specCacheKey = '';
  private specBinStarts = new Uint16Array(0);
  private specBinEnds = new Uint16Array(0);
  private specTilts = new Float32Array(0);

  // Reusable time-domain scope telemetry object (zero per-frame allocation)
  private scopeMetaResult: TimeDomainScopeMeta = {
    active: false,
    sampleRate: 48000,
    peakDb: -96,
    rmsDb: -96,
  };

  // Voices & Sequencer
  private activeVoices: ActiveVoice[] = [];
  private voiceTimers = new Set<number>();
  private seqTimer: number | null = null;
  private stepIndex = 0;
  private chordIndex = 0;

  // Modulation & Per-LFO ADS Envelope Tracking (pre-allocated scratch buffers for 60fps loop)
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
  private lastDriveVal = -1;
  private lastPreampDrive = -1;

  // Native JUCE 8 host bridge state (zero-allocation per-frame buffers)
  private nativeHost = isNativeJuceHost();
  private nativeTelemetryActive = false;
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
    vuLeft: 0,
    vuRight: 0,
    peakLeft: false,
    peakRight: false,
    activeChordName: 'Cm9',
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

  public subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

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

  public setCrossMod(crossMod: CrossModRouting): void {
    this.crossMod = { ...crossMod };
  }

  public setBaseParams(params: Record<string, number>): void {
    this.baseParams = { ...params };
    this.rebuildParamKeys();
  }

  public setParam(id: string, value: number): void {
    const isNew = !(id in this.baseParams);
    this.baseParams[id] = clamp(value, 0, 1);
    if (isNew && !id.endsWith('.morph') && !id.endsWith('.xfade')) {
      this.nonInternalParamKeys.push(id);
    }
  }

  public setBpm(bpm: number): void {
    this.bpm = clamp(bpm, 40, 240);
    if (this.isPlaying && this.pattern !== 'manual') {
      this.restartSequencer();
    }
  }

  public setWetDryMix(mix: number): void {
    this.wetDryMix = clamp(mix, 0, 1);
    if (this.ctx && this.lensDryGain && this.lensWetGain) {
      const t = this.ctx.currentTime;
      const wet = this.lfoLensBypassed ? 0 : this.wetDryMix;
      this.lensWetGain.gain.setTargetAtTime(wet, t, 0.015);
      this.lensDryGain.gain.setTargetAtTime(1 - wet, t, 0.015);
    }
  }

  public setModDepthMultiplier(multiplier: number): void {
    this.modDepthMultiplier = clamp(multiplier, 0, 2);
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
    this.masterVolume = clamp(vol, 0, 1);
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

  public applyNativeTelemetry(t: {
    vuLeft: number;
    vuRight: number;
    peakLeft: boolean;
    peakRight: boolean;
  }): void {
    this.nativeTelemetryActive = true;
    this.telemetry.vuLeft +=
      (t.vuLeft - this.telemetry.vuLeft) * (t.vuLeft > this.telemetry.vuLeft ? 0.45 : 0.18);
    this.telemetry.vuRight +=
      (t.vuRight - this.telemetry.vuRight) * (t.vuRight > this.telemetry.vuRight ? 0.45 : 0.18);
    this.telemetry.peakLeft = t.peakLeft || this.telemetry.vuLeft > 0.86;
    this.telemetry.peakRight = t.peakRight || this.telemetry.vuRight > 0.86;
  }

  /** Registers external MIDI CC target mappings for native AU/VST3 MIDI output. */
  public setStripCcTargets(
    targets: Array<{ id: string; kind?: 'external' | 'internal'; channel: number; cc: number }>
  ): void {
    this.stripCcTargetMap.clear();
    for (let i = 0; i < targets.length; i++) {
      const t = targets[i];
      if (t.kind === 'internal') continue;
      this.stripCcTargetMap.set(t.id, { channel: t.channel, cc: t.cc });
    }
  }

  /** Links browser-preview Demo Synth parameters to learned external MIDI CC parameter IDs. */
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
    this.lensDriveShaper.curve = getDriveCurve(0.01);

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
    this.preampShaper.curve = getDriveCurve(0.05);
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

    // Dedicated high-resolution 2048-sample stereo time-domain scope analysers (post-limiter final output)
    this.scopeAnalyserL = ctx.createAnalyser();
    this.scopeAnalyserR = ctx.createAnalyser();
    this.scopeAnalyserL.fftSize = 2048;
    this.scopeAnalyserR.fftSize = 2048;

    this.spectrumAnalyser = ctx.createAnalyser();
    this.spectrumAnalyser.fftSize = 1024;
    this.spectrumAnalyser.minDecibels = -88;
    this.spectrumAnalyser.maxDecibels = -10;
    this.spectrumAnalyser.smoothingTimeConstant = 0.76;
    this.spectrumBuffer = new Uint8Array(this.spectrumAnalyser.frequencyBinCount);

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
    limiter.connect(this.spectrumAnalyser);
    splitter.connect(this.analyserL, 0);
    splitter.connect(this.analyserR, 1);
    splitter.connect(this.scopeAnalyserL, 0);
    splitter.connect(this.scopeAnalyserR, 1);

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

    const voice: ActiveVoice = { osc1, osc2, subOsc, osc2Gain, subGain, voiceGain, baseFreq };
    this.activeVoices.push(voice);

    if (holdSeconds > 0) {
      const release = 0.15 + (this.telemetry.effectiveParams['synth.decay'] ?? 0.55) * 0.85;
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

      // Reuse pre-allocated scratch map (clear previous keys in-place)
      const modSums = this.activeModSums;
      for (const k in modSums) {
        modSums[k] = 0;
      }
      const rawEnveloped = this.rawEnvelopedScratch;
      const depthFactors = this.depthFactorsScratch;
      const lfos = this.lfos;
      const lfoCount = lfos.length;

      // Pass 1: Evaluate each LFO channel's individual oscillator, smoothing & ADS envelope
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
          const instHz = baseHz * rateFactor * xmodRateFactor;
          nextCont = (this.lfoContinuousPhase[lfoId] ?? 0) + dt * instHz;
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
          const hz = (this.bpm / 60 / divBeats) * rateFactor;
          nextCont = (this.lfoContinuousPhase[lfoId] ?? 0) + dt * hz;
        } else {
          const hz = lfo.rateHz * rateFactor;
          nextCont = (this.lfoContinuousPhase[lfoId] ?? 0) + dt * hz;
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
          const depthFactor = depthFactors[lfoId];
          const contribution =
            shaped * lfo.depth * depthFactor * this.modDepthMultiplier * this.wetDryMix;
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
      } else {
        this.applyAudioParameters();
      }
      this.updateMeters();
      this.listeners.forEach((fn) => fn());

      this.rafId = window.requestAnimationFrame(tick);
    };
    this.rafId = window.requestAnimationFrame(tick);
  }

  /**
   * Packs active outgoing MIDI CC target values into the pre-allocated native bridge frame.
   */
  private pushNativeModFrame(): void {
    const p = this.telemetry.effectiveParams;
    const frame = this.nativeModFrame;

    const midiList = frame.midiTargets;
    midiList.length = 0;

    const currentIds = this.nativeCurrentCcIds;
    currentIds.clear();
    let usedChannelCcMask = 0;

    if (!this.lfoLensBypassed) {
      for (let i = 0; i < this.lfos.length; i++) {
        const lfo = this.lfos[i];
        const targetId = lfo.targetParamId;
        if (!lfo.enabled || !targetId || !targetId.startsWith('cc.') || currentIds.has(targetId)) {
          continue;
        }
        const cfg = this.stripCcTargetMap.get(targetId);
        if (!cfg) continue;

        // Deduplicate by (channel, cc) so two cards never fight on the same MIDI CC
        let dup = false;
        for (let j = 0; j < midiList.length; j++) {
          if (midiList[j].channel === cfg.channel && midiList[j].cc === cfg.cc) {
            dup = true;
            break;
          }
        }
        if (dup) continue;

        currentIds.add(targetId);
        usedChannelCcMask++;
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

    // Any CC target that was modulated last frame but is no longer modulated snaps cleanly
    // back to its resting knob value once (unless another active slot owns that same CC).
    if (this.nativePrevCcIds.size > 0 || usedChannelCcMask > 0) {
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

    nativeSendModFrame(frame);
  }

  private applyAudioParameters(): void {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const p = this.telemetry.effectiveParams;

    // Model 74 Synth
    if (this.synthToneFilter) {
      const toneHz = normToSynthToneHz(p['synth.tone'] ?? 0.64);
      this.synthToneFilter.frequency.setTargetAtTime(toneHz, t, 0.018);
    }
    if (this.activeVoices.length > 0) {
      const detuneNorm = p['synth.detune'] ?? 0.26;
      const pitchNorm = p['synth.vibrato'] ?? 0.5;
      const spread = 2 + detuneNorm * 32;
      const pitchCents = (pitchNorm - 0.5) * 400;
      for (let i = 0; i < this.activeVoices.length; i++) {
        const v = this.activeVoices[i];
        v.osc1.detune.setTargetAtTime(-spread + pitchCents, t, 0.015);
        v.osc2.detune.setTargetAtTime(spread + pitchCents, t, 0.015);
        v.subOsc.detune.setTargetAtTime(pitchCents, t, 0.015);
      }
    }

    // Single allocation-free scan for active internal modules
    let filterActive = false;
    let gateActive = false;
    let panActive = false;
    if (!this.lfoLensBypassed) {
      for (let i = 0; i < this.lfos.length; i++) {
        const l = this.lfos[i];
        if (!l.enabled) continue;
        if (l.internalFunction === 'filter') filterActive = true;
        else if (l.internalFunction === 'gate') gateActive = true;
        else if (l.internalFunction === 'pan') panActive = true;
      }
    }

    if (this.lensFilter && this.lensDriveShaper) {
      if (!filterActive) {
        this.lensFilter.type = 'lowpass';
        this.lensFilter.frequency.setTargetAtTime(19500, t, 0.025);
        this.lensFilter.Q.setTargetAtTime(0.7, t, 0.025);
        if (this.lastDriveVal !== 0) {
          this.lensDriveShaper.curve = getDriveCurve(0.005);
          this.lastDriveVal = 0;
        }
      } else {
        this.lensFilter.type = this.filterMode;
        const cutoffNorm = p['lens.filter.cutoff'] ?? 0.62;
        const resNorm = p['lens.filter.resonance'] ?? 0.28;
        const driveNorm = p['lens.filter.drive'] ?? 0.2;
        const cutoffHz = normToFilterCutoffHz(cutoffNorm);
        const qVal = 0.6 + resNorm * 14.5;

        this.lensFilter.frequency.setTargetAtTime(cutoffHz, t, 0.012);
        this.lensFilter.Q.setTargetAtTime(qVal, t, 0.015);
        if (Math.abs(driveNorm - this.lastDriveVal) > 0.025) {
          this.lensDriveShaper.curve = getDriveCurve(driveNorm);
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
        this.lensPanner.pan.setTargetAtTime(clamp(panValue, -1, 1), t, 0.012);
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
        const delaySec = normToEchoDelaySec(p['echo.time'] ?? 0.42);
        const fdbk = Math.min(0.86, (p['echo.feedback'] ?? 0.38) * 0.85);
        const toneHz = normToEchoToneHz(p['echo.tone'] ?? 0.55);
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
        const chRate = normToChorusRateHz(p['space.chorusRate'] ?? 0.25);
        const chDepth = (p['space.chorusDepth'] ?? 0.36) * 0.008;
        const verbTone = normToReverbToneHz(p['space.reverbTone'] ?? 0.62);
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
        if (Math.abs(sat - this.lastPreampDrive) > 0.025) {
          this.preampShaper.curve = getDriveCurve(sat * 0.9);
          this.lastPreampDrive = sat;
        }
        this.preampTiltFilter.gain.setTargetAtTime(tilt, t, 0.02);
        this.preampTrim.gain.setTargetAtTime(trim, t, 0.02);
      }
    }
  }

  private updateMeters(): void {
    if (this.nativeTelemetryActive) return;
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
    const len = this.meterBufferL.length;
    for (let i = 0; i < len; i++) {
      const l = this.meterBufferL[i];
      const r = this.meterBufferR[i];
      sumL += l * l;
      sumR += r * r;
    }
    const rmsL = Math.sqrt(sumL / len);
    const rmsR = Math.sqrt(sumR / len);

    const targetL = Math.min(1.1, Math.pow(rmsL * 3.1, 0.72));
    const targetR = Math.min(1.1, Math.pow(rmsR * 3.1, 0.72));

    this.telemetry.vuLeft +=
      (targetL - this.telemetry.vuLeft) * (targetL > this.telemetry.vuLeft ? 0.35 : 0.12);
    this.telemetry.vuRight +=
      (targetR - this.telemetry.vuRight) * (targetR > this.telemetry.vuRight ? 0.35 : 0.12);
    this.telemetry.peakLeft = this.telemetry.vuLeft > 0.86;
    this.telemetry.peakRight = this.telemetry.vuRight > 0.86;
  }

  private ensureSpectrumLookup(count: number, binCount: number, sampleRate: number): void {
    const key = `${count}:${binCount}:${sampleRate}`;
    if (this.specCacheKey === key) return;
    this.specCacheKey = key;

    const starts = new Uint16Array(count);
    const ends = new Uint16Array(count);
    const tilts = new Float32Array(count);

    const nyquist = sampleRate * 0.5;
    const minFreq = 45;
    const maxFreq = Math.min(16000, nyquist * 0.92);
    const logRatio = maxFreq / minFreq;
    const denom = Math.max(1, count - 1);

    for (let i = 0; i < count; i++) {
      const fStart = minFreq * Math.pow(logRatio, i / count);
      const fEnd = minFreq * Math.pow(logRatio, (i + 1) / count);
      const binStart = Math.max(1, Math.floor((fStart / nyquist) * binCount));
      const binEnd = Math.min(binCount - 1, Math.max(binStart, Math.ceil((fEnd / nyquist) * binCount)));
      starts[i] = binStart;
      ends[i] = binEnd;
      tilts[i] = 0.88 + (i / denom) * 0.34;
    }

    this.specBinStarts = starts;
    this.specBinEnds = ends;
    this.specTilts = tilts;
  }

  /**
   * Populates `outBands` (0..1 per band) with logarithmically spaced real-time FFT magnitudes
   * from 45 Hz to 16 kHz. Returns true if active signal energy is present.
   */
  public readSpectrumBands(outBands: Float32Array): boolean {
    const count = outBands.length;
    if (!this.spectrumAnalyser || !this.ctx) {
      for (let i = 0; i < count; i++) outBands[i] *= 0.85;
      return false;
    }

    this.spectrumAnalyser.getByteFrequencyData(this.spectrumBuffer);
    const binCount = this.spectrumBuffer.length;
    this.ensureSpectrumLookup(count, binCount, this.ctx.sampleRate);

    const starts = this.specBinStarts;
    const ends = this.specBinEnds;
    const tilts = this.specTilts;
    let hasEnergy = false;

    for (let i = 0; i < count; i++) {
      const binStart = starts[i];
      const binEnd = ends[i];
      let peak = 0;
      let sum = 0;
      for (let b = binStart; b <= binEnd; b++) {
        const v = this.spectrumBuffer[b];
        if (v > peak) peak = v;
        sum += v;
      }
      const avg = sum / (binEnd - binStart + 1);
      const combined = (peak * 0.65 + avg * 0.35) / 255;
      const val = Math.min(1, Math.pow(combined, 0.88) * tilts[i]);
      outBands[i] = val;
      if (val > 0.025) hasEnergy = true;
    }

    return hasEnergy;
  }

  /**
   * Reads high-resolution 2048-sample stereo floating-point time-domain audio data
   * from the final post-modulation, post-FX, post-limiter output bus.
   * Reuses a pre-allocated result object to avoid 60fps heap allocations.
   */
  public readTimeDomainScope(
    outLeft: Float32Array<ArrayBuffer>,
    outRight: Float32Array<ArrayBuffer>
  ): TimeDomainScopeMeta {
    const res = this.scopeMetaResult;
    if (!this.scopeAnalyserL || !this.scopeAnalyserR || !this.ctx) {
      outLeft.fill(0);
      outRight.fill(0);
      res.active = false;
      res.sampleRate = 48000;
      res.peakDb = -96;
      res.rmsDb = -96;
      return res;
    }

    this.scopeAnalyserL.getFloatTimeDomainData(outLeft);
    this.scopeAnalyserR.getFloatTimeDomainData(outRight);

    let peak = 0;
    let sumSq = 0;
    const n = outLeft.length;
    for (let i = 0; i < n; i++) {
      const l = outLeft[i];
      const r = outRight[i];
      const absMax = Math.max(Math.abs(l), Math.abs(r));
      if (absMax > peak) peak = absMax;
      sumSq += 0.5 * (l * l + r * r);
    }

    const rms = Math.sqrt(sumSq / Math.max(1, n));
    res.active = peak > 0.0012;
    res.sampleRate = this.ctx.sampleRate;
    res.peakDb = peak > 0.00002 ? Math.max(-96, 20 * Math.log10(peak)) : -96;
    res.rmsDb = rms > 0.00002 ? Math.max(-96, 20 * Math.log10(rms)) : -96;
    return res;
  }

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
