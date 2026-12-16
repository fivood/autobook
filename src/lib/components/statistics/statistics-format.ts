/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, AutoBook Authors
 * All rights reserved.
 *
 * Shared number formatting for the statistics panels. The daily summary and
 * the year view have to agree on what "2h13m" and "1.2万" look like, and they
 * only agree if it is one function.
 */

export function formatDuration(sec: number): string {
  if (sec < 60) return `${Math.round(sec)}s`;
  // Round to whole minutes first: rounding the leftover minutes on their own
  // turned 7h59m40s into "7h60m".
  const minutes = Math.round(sec / 60);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (!h) return `${m}m`;
  return m ? `${h}h${m}m` : `${h}h`;
}

export function formatChars(n: number): string {
  if (n >= 10000) return `${(n / 10000).toFixed(1)}万`;
  return `${n}`;
}
