export interface ChordDefinition {
  name: string;
  notes: number[];
}

export const CHORD_PROGRESSION: ChordDefinition[] = [
  { name: 'Cm9', notes: [48, 55, 58, 62, 63] },
  { name: 'Fm9', notes: [41, 53, 56, 60, 63] },
  { name: 'AbMaj7', notes: [44, 51, 55, 60, 63] },
  { name: 'G7alt', notes: [43, 50, 53, 59, 63] },
];

export function normToFilterCutoffHz(norm: number): number {
  return 75 * Math.pow(210, norm);
}

export function normToSynthToneHz(norm: number): number {
  return 180 * Math.pow(75, norm);
}

export function normToEchoDelaySec(norm: number): number {
  return 0.06 + norm * 0.68;
}

export function normToEchoToneHz(norm: number): number {
  return 280 * Math.pow(32, norm);
}

export function normToChorusRateHz(norm: number): number {
  return 0.15 + norm * 4.35;
}

export function normToReverbToneHz(norm: number): number {
  return 400 * Math.pow(24, norm);
}

export function normToAttackSec(attackNorm: number): number {
  return 0.002 + Math.pow(attackNorm, 1.8) * 2.4;
}

export function normToDecaySec(decayNorm: number): number {
  return 0.03 + Math.pow(decayNorm, 1.8) * 3.0;
}

export function formatSecOrMs(sec: number): string {
  return sec >= 1 ? `${sec.toFixed(2)} s` : `${Math.round(sec * 1000)} ms`;
}

export function formatHzLabel(hz: number): string {
  return hz >= 1000 ? `${(hz / 1000).toFixed(2)} kHz` : `${Math.round(hz)} Hz`;
}
