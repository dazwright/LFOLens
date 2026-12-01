export interface NativeHostInfo {
  nativeHost: boolean;
  manufacturer: string;
  pluginName: string;
  platform: string;
}

export interface NativeIncomingMidi {
  seq: number;
  channel: number;
  cc: number;
  value: number;
}

export interface NativeTelemetry {
  bpm: number;
  vuLeft: number;
  vuRight: number;
  peakLeft: boolean;
  peakRight: boolean;
  incomingMidi?: NativeIncomingMidi;
}

export interface NativeReadyResponse {
  hostInfo: NativeHostInfo;
  bpm: number;
}

export interface NativeDspConfig {
  filterEnabled: boolean;
  filterMode: number; // 0=lowpass, 1=bandpass, 2=highpass
  gateEnabled: boolean;
  panEnabled: boolean;
  wetDryMix: number;
  outputGain: number;
}

export interface NativeMidiTargetFrame {
  channel: number;
  cc: number;
  value: number;
}

export interface NativeModFrame {
  filterCutoff: number;
  filterReso: number;
  filterDrive: number;
  gateDepth: number;
  gateFloor: number;
  panPos: number;
  panWidth: number;
  lfoOutputs: number[];
  midiTargets: NativeMidiTargetFrame[];
}

interface JuceBackend {
  emitEvent: (eventId: string, payload: unknown) => void;
  addEventListener: (eventId: string, listener: (payload: unknown) => void) => unknown;
  removeEventListener?: (token: unknown) => void;
}

interface JuceWindow extends Window {
  __JUCE__?: {
    backend?: JuceBackend;
    initialisationData?: Record<string, unknown[]>;
  };
}

/** Returns the injected JUCE 8 WebView backend bridge when running inside the native plugin. */
function getJuceBackend(): JuceBackend | null {
  if (typeof window === 'undefined') return null;
  const w = window as JuceWindow;
  return w.__JUCE__?.backend ?? null;
}

/** Returns true when the UI is hosted inside the native JUCE AU/VST3 plugin WebView. */
export function isNativeJuceHost(): boolean {
  return getJuceBackend() !== null;
}

/** Reads static plugin metadata injected by the native JUCE host at startup. */
export function getNativeHostInfo(): NativeHostInfo | null {
  if (typeof window === 'undefined') return null;
  const w = window as JuceWindow;
  const raw = w.__JUCE__?.initialisationData?.lfoLensHost?.[0];
  if (raw && typeof raw === 'object') {
    const obj = raw as Partial<NativeHostInfo>;
    return {
      nativeHost: true,
      manufacturer: obj.manufacturer || 'Daz Corp',
      pluginName: obj.pluginName || 'LFO Lens',
      platform: obj.platform || 'Desktop',
    };
  }
  if (w.__JUCE__?.backend) {
    return {
      nativeHost: true,
      manufacturer: 'Daz Corp',
      pluginName: 'LFO Lens',
      platform: 'Desktop',
    };
  }
  return null;
}

interface PendingRequest {
  resolve: (data: unknown) => void;
  reject: (err: Error) => void;
  timer: number;
}

let nextReqId = 1;
let responseListenerRegistered = false;
const pendingRequests = new Map<number, PendingRequest>();

function ensureResponseListener(): void {
  if (responseListenerRegistered) return;
  const backend = getJuceBackend();
  if (!backend) return;

  responseListenerRegistered = true;
  backend.addEventListener('lfoLensResponse', (raw: unknown) => {
    if (!raw || typeof raw !== 'object') return;
    const msg = raw as {
      requestId?: number;
      ok?: boolean;
      data?: unknown;
      error?: string;
    };
    const id = Number(msg.requestId);
    const pending = pendingRequests.get(id);
    if (!pending) return;

    window.clearTimeout(pending.timer);
    pendingRequests.delete(id);

    if (msg.ok) {
      pending.resolve(msg.data);
    } else {
      pending.reject(new Error(msg.error || 'Native host request failed'));
    }
  });
}

function sendNativeRequest<T>(action: string, payload: Record<string, unknown> = {}): Promise<T> {
  const backend = getJuceBackend();
  if (!backend) {
    return Promise.reject(new Error('Native JUCE host not available'));
  }
  ensureResponseListener();

  const requestId = nextReqId++;
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      pendingRequests.delete(requestId);
      reject(new Error(`Native host timeout for action "${action}"`));
    }, 10000);

    pendingRequests.set(requestId, {
      resolve: (data) => resolve(data as T),
      reject,
      timer,
    });

    backend.emitEvent('lfoLensRequest', {
      requestId,
      action,
      payload,
    });
  });
}

export function nativeReady(): Promise<NativeReadyResponse> {
  return sendNativeRequest<NativeReadyResponse>('ready');
}

export function nativeSetDspConfig(config: NativeDspConfig): Promise<void> {
  return sendNativeRequest<void>('setDspConfig', { ...config });
}

export function nativeTriggerCcPulse(channel: number, cc: number): Promise<void> {
  return sendNativeRequest<void>('triggerCcPulse', { channel, cc });
}

export function nativeSetManualCc(channel: number, cc: number, value: number): Promise<void> {
  return sendNativeRequest<void>('setManualCc', { channel, cc, value });
}

export function nativeSendModFrame(frame: NativeModFrame): void {
  const backend = getJuceBackend();
  if (!backend) return;
  backend.emitEvent('lfoLensModFrame', frame);
}

export function subscribeNativeTelemetry(
  listener: (telemetry: NativeTelemetry) => void
): () => void {
  const backend = getJuceBackend();
  if (!backend) return () => {};
  const token = backend.addEventListener('lfoLensTelemetry', (raw: unknown) => {
    if (!raw || typeof raw !== 'object') return;
    listener(raw as NativeTelemetry);
  });
  return () => {
    if (token !== undefined && backend.removeEventListener) {
      backend.removeEventListener(token);
    }
  };
}
