import test from 'node:test';
import assert from 'node:assert/strict';
import { updateErrorKey } from '../src/lib/functions/updater/update-error.ts';

test('updater errors map to friendly keys', () => {
  const cases: [string, string | null][] = [
    [
      'None of the fallback platforms `["darwin-x86_64-app", "darwin-x86_64"]` were found in the response `platforms` object',
      'update.error.platformMissing'
    ],
    ['the platform `windows-x86_64` was not found in the response `platforms` object', 'update.error.platformMissing'],
    ['The signature verification failed', 'update.error.signature'],
    ['Authentication failed or was cancelled', 'update.error.cancelled'],
    ['`Download request failed with status: 404 Not Found`', 'update.error.download'],
    ['Could not fetch a valid release JSON from the remote', 'update.error.badFeed'],
    ['expected value at line 1 column 1', 'update.error.badFeed'],
    ['error sending request for url (https://updates.fivood.com/latest.json)', 'update.error.network'],
    ['operation timed out', 'update.error.network'],
    ['Failed to install package', null]
  ];
  for (const [msg, key] of cases) assert.equal(updateErrorKey(msg), key, msg);
});
