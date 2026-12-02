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

/** Maps normalized 0..1 Demo Target Synth filter tone to Hz (180 Hz .. 13.5 kHz). */
export function normToSynthToneHz(norm: number): number {
  return 180 * Math.pow(75, norm);
}

/** Maps normalized 0..1 Delay or Rise knob value into 0..4.0 seconds with fine precision near 0 ms. */
export function normToFadeSec(norm: number): number {
  if (norm <= 0.001) return 0;
  return Math.pow(norm, 2) * 4.0;
}

/** Formats seconds into clean ms or s display text. */
export function formatSecOrMs(sec: number): string {
  return sec >= 1 ? `${sec.toFixed(2)} s` : `${Math.round(sec * 1000)} ms`;
}

/** Formats normalized Delay or Rise time, showing "Off" at zero. */
export function formatDelayOrRise(norm: number): string {
  if (norm <= 0.001) return 'Off';
  return formatSecOrMs(normToFadeSec(norm));
}

/** Formats a frequency in Hz or kHz for parameter readouts. */
export function formatHzLabel(hz: number): string {
  return hz >= 1000 ? `${(hz / 1000).toFixed(2)} kHz` : `${Math.round(hz)} Hz`;
}
