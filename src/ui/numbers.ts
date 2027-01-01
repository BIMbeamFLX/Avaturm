/** Seconds as 4:07 or 1:04:07. */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const two = (n: number) => String(n).padStart(2, '0');
  const hours = Math.floor(s / 3600);
  const minutes = Math.floor(s / 60) % 60;
  return hours ? `${hours}:${two(minutes)}:${two(s % 60)}` : `${minutes}:${two(s % 60)}`;
}

/** With a sign on both sides of zero, and a real minus. */
export function signed(value: number): string {
  if (value === 0) return '0';
  return value > 0 ? `+${value}` : `\u2212${-value}`;
}

export function percent(share: number): string {
  return `${Math.floor(share * 100 + 1e-9)} %`;
}

export function clamp(value: number, min = 0, max = 1): number {
  return Math.min(max, Math.max(min, value));
}

/** One step towards a value that is reached in the end. Larger steps come closer. */
export function approach(value: number, wanted: number, step: number): number {
  const next = wanted + (value - wanted) * Math.exp(-step);
  return Math.abs(next - wanted) < 0.004 ? wanted : next;
}

/** Slow start, slow end, from 0 to 1. */
export function smooth(x: number): number {
  const c = clamp(x);
  return c * c * (3 - 2 * c);
}

/** Where a peak 0..1 is on a meter that starts at -30 dB. */
export function onMeter(peak: number): number {
  return clamp(1 + (20 * Math.log10(Math.max(peak, 1e-6))) / 30);
}
