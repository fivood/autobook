// Twin of the desktop sync client. Lives in mobile-typewriter so the PWA
// doesn't need to import across project boundaries; the wire protocol is
// owned by stats-sync/src/index.ts (the Cloudflare Worker).

export const SYNC_ENDPOINT = 'https://sync.fivood.com/sync';

/** How much of a device's day came from playback. Optional at every level:
 * a missing split means "unknown", not "zero" (this PWA sent none until
 * 2027-01, desktop builds before 1.47 never do). */
export interface ModeTotals {
  ttsSeconds?: number;
  ttsChars?: number;
  twSeconds?: number;
  twChars?: number;
}

export interface DayClients {
  clients: Record<string, number>;
  /** Per-device chars-read totals; absent when only pre-chars-sync clients
   * (this PWA before mid-2026, or older desktop builds) have reported for
   * this day. Merged server-side with the same max-by-device rule as
   * `clients`. */
  charsClients?: Record<string, number>;
  modes?: Record<string, ModeTotals>;
  updatedAt?: number;
}
export interface RemoteState {
  v: 1;
  books: Record<string, Record<string, DayClients>>;
}

export function generateToken(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function generateDeviceId(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function isValidToken(t: string): boolean {
  return /^[0-9a-f]{32}$/i.test(t);
}

export async function pullState(token: string, signal?: AbortSignal): Promise<RemoteState> {
  const res = await fetch(`${SYNC_ENDPOINT}?token=${token}`, { signal });
  if (!res.ok) throw new Error(`pull ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data = await res.json();
  if (!data || data.v !== 1) return { v: 1, books: {} };
  return data as RemoteState;
}

export interface PushPayload {
  books: RemoteState['books'];
}

/** This device's own record of what was read on it. */
export interface LocalStats {
  /** books[title][YYYY-MM-DD] = secondsByThisDevice */
  books: Record<string, Record<string, number>>;
  /** Same shape, characters. Optional: caches from before chars sync lack it. */
  booksChars?: Record<string, Record<string, number>>;
  /** Same shape, the typewriter's share of the two above. */
  modes?: Record<string, Record<string, ModeTotals>>;
}

/** The worker clamps a day to this; comparing unclamped would never settle. */
const SECONDS_IN_DAY = 86400;
/** The worker refuses bodies over 64 KB, which is also the browser's limit for
 * a keepalive request. Headroom for the outer braces. */
const MAX_BATCH_BYTES = 60 * 1024;

/**
 * Days where this device has read more than the server has on record for it,
 * packed into requests the worker accepts.
 *
 * Compared against the server's own state rather than a local "already pushed"
 * list: the worker's read-merge-write on KV isn't atomic, so another device
 * pushing in the same moment can drop our update, and this way the next sync
 * sees the gap and sends it again. It also covers a changed token for free.
 */
export function pendingBatches(
  local: LocalStats,
  remote: RemoteState | undefined,
  device: string
): { payload: PushPayload; days: number }[] {
  const batches: { payload: PushPayload; days: number }[] = [];
  const encoder = new TextEncoder();
  let size = Infinity;
  const titles = new Set([...Object.keys(local.books), ...Object.keys(local.booksChars ?? {})]);
  for (const title of titles) {
    const seconds = local.books[title] ?? {};
    const chars = local.booksChars?.[title] ?? {};
    for (const date of new Set([...Object.keys(seconds), ...Object.keys(chars)])) {
      const mySeconds = Math.min(SECONDS_IN_DAY, Math.round(seconds[date] || 0));
      const myChars = Math.round(chars[date] || 0);
      const known = remote?.books[title]?.[date];
      // The split needs no comparison of its own: it only grows along with these.
      if (
        mySeconds <= (known?.clients?.[device] || 0) &&
        myChars <= (known?.charsClients?.[device] || 0)
      ) {
        continue;
      }
      const entry: DayClients = { clients: { [device]: mySeconds } };
      if (myChars > 0) entry.charsClients = { [device]: myChars };
      const split = local.modes?.[title]?.[date];
      if (split) entry.modes = { [device]: split };

      const bytes = encoder.encode(JSON.stringify({ [title]: { [date]: entry } })).length;
      if (size + bytes > MAX_BATCH_BYTES) {
        batches.push({ payload: { books: {} }, days: 0 });
        size = 0;
      }
      size += bytes;
      const batch = batches[batches.length - 1];
      (batch.payload.books[title] ??= {})[date] = entry;
      batch.days += 1;
    }
  }
  return batches;
}

/**
 * `keepalive` lets the request outlive the page, for the push made as the
 * screen locks. No content-type header on purpose: application/json needs a
 * CORS preflight, a second round trip there may be no time for. The worker
 * parses the body as JSON either way.
 */
export async function pushDelta(
  token: string,
  payload: PushPayload,
  keepalive = false
): Promise<RemoteState> {
  const res = await fetch(`${SYNC_ENDPOINT}?token=${token}`, {
    method: 'POST',
    body: JSON.stringify(payload),
    keepalive
  });
  if (!res.ok) throw new Error(`push ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return (await res.json()) as RemoteState;
}
