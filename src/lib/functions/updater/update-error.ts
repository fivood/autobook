/**
 * tauri-plugin-updater hands back its Rust error text verbatim, e.g.
 * "None of the fallback platforms [...] were found in the response `platforms`
 * object" — what a Mac Intel user saw in 1.65.0 while that build was still
 * uploading. Map what we can explain to an i18n key; null keeps the raw text.
 * Strings are from tauri-plugin-updater 2.10 error.rs, reqwest and minisign.
 */
export type UpdateErrorKey =
  | 'update.error.platformMissing'
  | 'update.error.signature'
  | 'update.error.cancelled'
  | 'update.error.download'
  | 'update.error.badFeed'
  | 'update.error.network';

const RULES: [UpdateErrorKey, RegExp][] = [
  ['update.error.platformMissing', /`platforms` object/i],
  ['update.error.signature', /signature|minisign/i],
  ['update.error.cancelled', /authentication failed or was cancelled/i],
  ['update.error.download', /download request failed/i],
  ['update.error.badFeed', /valid release json|error decoding response body|at line \d+ column \d+/i],
  ['update.error.network', /error sending request|timed out|timeout|dns error|connect/i]
];

export function updateErrorKey(message: string): UpdateErrorKey | null {
  return RULES.find(([, re]) => re.test(message))?.[0] ?? null;
}
