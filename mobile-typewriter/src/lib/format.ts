import { tImmediate } from '$lib/i18n';

export function formatDuration(seconds: number): string {
  if (seconds < 60) return tImmediate('duration.seconds', { n: seconds });
  const m = Math.floor(seconds / 60);
  if (m < 60) return tImmediate('duration.minutes', { n: m });
  const h = Math.floor(m / 60);
  return tImmediate('duration.hours', { h, m: m % 60 });
}
