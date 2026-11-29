export function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

export function wrap01(value: number): number {
  return ((value % 1) + 1) % 1;
}

export function normalizePhaseOffset(phaseDeg: number): number {
  return (((phaseDeg % 360) + 360) % 360) / 360;
}
