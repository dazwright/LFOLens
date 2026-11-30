export interface NativeHostInfo {
  nativeHost: boolean;
  manufacturer: string;
  pluginName: string;
  platform: string;
}

export interface NativePluginSummary {
  id: string;
  name: string;
  manufacturer: string;
  format: 'AU' | 'VST3' | string;
  category: 'instrument' | 'effect';
  isInstrument: boolean;
  pluginCategory?: string;
  version?: string;
}

export interface NativeHostedParam {
  index: number;
  id: string;
  name: string;
  label: string;
  value: number;
  defaultValue: number;
  text: string;
}

export interface NativeHostedPlugin {
  id: string;
  name: string;
  manufacturer: string;
  format: 'AU' | 'VST3' | string;
  category: 'instrument' | 'effect';
  bypassed: boolean;
  hasEditor: boolean;
  params: NativeHostedParam[];
}

export interface NativeScanProgress {
  scanning: boolean;
  progress: number;
  currentPlugin: string;
  plugins: NativePluginSummary[];
}

export interface NativeTelemetry {
  bpm: number;
  vuLeft: number;
  vuRight: number;
  peakLeft: boolean;
  peakRight: boolean;
}

export interface NativeReadyResponse {
  hostInfo: NativeHostInfo;
  plugins: NativePluginSummary[];
  activePlugin: NativeHostedPlugin | null;
  bpm: number;
  scanning: boolean;
}

export interface NativeDspConfig {
  filterEnabled: boolean;
  filterMode: number; // 0=lowpass, 1=bandpass, 2=highpass
  gateEnabled: boolean;
  panEnabled: boolean;
  wetDryMix: number;
  outputGain: number;
}

export interface NativeModFrame {
  filterCutoff: number;
  filterReso: number;
  filterDrive: number;
  gateDepth: number;
  gateFloor: number;
  panPos: number;
  panWidth: number;
  hostedParams: Array<{ index: number; value: number }>;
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

function getJuceBackend(): JuceBackend | null {
  if (typeof window === 'undefined') return null;
  const w = window as JuceWindow;
  return w.__JUCE__?.backend ?? null;
}

export function isNativeJuceHost(): boolean {
  return getJuceBackend() !== null;
}

export function getNativeHostInfo(): NativeHostInfo | null {
  if (typeof window === 'undefined') return null;
  const w = window as JuceWindow;
  const raw = w.__JUCE__?.initialisationData?.lfoLensHost?.[0];
  if (raw && typeof raw === 'object') {
    return raw as NativeHostInfo;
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
    }, 15000);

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

export function nativeStartScan(forceRescan: boolean): Promise<{ started: boolean }> {
  return sendNativeRequest<{ started: boolean }>('startScan', { forceRescan });
}

export function nativeLoadPlugin(id: string): Promise<{ activePlugin: NativeHostedPlugin | null }> {
  return sendNativeRequest<{ activePlugin: NativeHostedPlugin | null }>('loadPlugin', { id });
}

export function nativeUnloadPlugin(): Promise<{ activePlugin: null }> {
  return sendNativeRequest<{ activePlugin: null }>('unloadPlugin');
}

export function nativeSetBypass(bypassed: boolean): Promise<{ bypassed: boolean }> {
  return sendNativeRequest<{ bypassed: boolean }>('setBypass', { bypassed });
}

export function nativeOpenPluginEditor(): Promise<{ opened: boolean }> {
  return sendNativeRequest<{ opened: boolean }>('openPluginEditor');
}

export function nativeSetHostedParam(index: number, value: number): Promise<{ text: string }> {
  return sendNativeRequest<{ text: string }>('setHostedParam', { index, value });
}

export function nativeSetDspConfig(config: NativeDspConfig): Promise<void> {
  return sendNativeRequest<void>('setDspConfig', { ...config });
}

export function nativeSendModFrame(frame: NativeModFrame): void {
  const backend = getJuceBackend();
  if (!backend) return;
  backend.emitEvent('lfoLensModFrame', frame);
}

export function subscribeNativeScanProgress(
  listener: (progress: NativeScanProgress) => void
): () => void {
  const backend = getJuceBackend();
  if (!backend) return () => {};
  const token = backend.addEventListener('lfoLensScanProgress', (raw: unknown) => {
    if (!raw || typeof raw !== 'object') return;
    listener(raw as NativeScanProgress);
  });
  return () => {
    if (token !== undefined && backend.removeEventListener) {
      backend.removeEventListener(token);
    }
  };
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
