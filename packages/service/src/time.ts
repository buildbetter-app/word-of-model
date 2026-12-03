export const MINUTE_MS = 60_000;
export const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

export function utcDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function addDays(day: string, days: number): string {
  return utcDay(Date.parse(`${day}T00:00:00.000Z`) + days * DAY_MS);
}

export function windowEnd(ms: number, period: number): number {
  return (Math.floor(ms / period) + 1) * period;
}

export function retryAfter(ms: number, end: number): number {
  return Math.ceil((end - ms) / 1000);
}

export function untilTomorrow(ms: number): number {
  return retryAfter(ms, windowEnd(ms, DAY_MS));
}
