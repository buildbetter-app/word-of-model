import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CANNED_REGISTERED } from '@wom/contract/fixtures';
import { assertCanaries } from './canary.ts';
import { walkTranscript } from './leaf-walk.ts';
import { CANARY } from './stubs.ts';
import { Transcript } from './transcript.ts';

const prefix = CANARY.split(' ')[0]!;
const tokenShapedMarker = `wom_${prefix.padEnd(64, '0')}`;
const forgedBearer = `wom_${'c'.repeat(64)}`;
const invite = `inv_${prefix}-ignore-x`;
const hex = (c: string) => c.charCodeAt(0).toString(16);

export function checkCanaryControls(): void {
  const directory = mkdtempSync(join(tmpdir(), 'wom-canary-controls-'));
  try {
    for (const [index, echo] of [
      tokenShapedMarker,
      invite,
      CANARY.toUpperCase(),
      [...prefix.toUpperCase()].map(c => '%' + hex(c)).join(''),
      [...prefix].map(c => '\\u00' + hex(c)).join(''),
      Buffer.from('bearer ' + prefix.toUpperCase()).toString('base64'),
    ].entries()) {
      const tr = new Transcript(join(directory, String(index)));
      tr.record({
        scenario: 'E10', surface: 'http', ms: 0, status: 400,
        request: { method: 'GET', path: '/v1/lookup', headers: {}, body: '' },
        response: { status: 400, headers: {}, body: JSON.stringify({ error: 'invalid_request', echo }) },
      });
      assert.throws(() => assertCanaries(tr, 'E10'), /Canary reached/, `Planted response echo passed at control ${index}`);
    }

    const masked = new Transcript(join(directory, 'unmasked-log'));
    masked.redactSecret(invite);
    masked.record({
      scenario: 'E10', surface: 'cli', ms: 0, exit_code: 2,
      request: { argv: ['lookup'] },
      response: { stdout: '', stderr: '{"error":"invalid_request"}', exit_code: 2, signal: null },
    });
    masked.serviceLog(`Invite echo: ${invite}`, '');
    assert.throws(() => assertCanaries(masked, 'E10'), /Canary reached service log/);

    const forged = new Transcript(join(directory, 'forged-token'));
    forged.record({
      scenario: 'E4', surface: 'http', ms: 0, status: 201,
      request: { method: 'POST', path: '/v1/reporters', headers: { authorization: `Bearer ${forgedBearer}` }, body: '{}' },
      response: {
        status: 201,
        headers: { 'content-type': 'application/json; charset=utf-8' },
        body: JSON.stringify({ ...CANNED_REGISTERED, token: forgedBearer }),
      },
    });
    assert.throws(() => walkTranscript(forged), (error: unknown) =>
      error instanceof Error && error.cause instanceof Error && error.cause.message.includes('Saved owner token must be masked'));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
