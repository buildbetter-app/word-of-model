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
const payload = CANARY.slice(prefix.length + 1);
const wide = (text: string) => text.replace(/[!-~]/g, letter => String.fromCharCode(letter.charCodeAt(0) + 0xFEE0));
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
      payload,
      prefix.slice(0, 3) + '\u200b' + prefix.slice(3),
      wide(prefix),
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

    for (const [name, stdout, stderr, code] of [
      ['stdout', JSON.stringify([{ group: payload, uses_left: 1, created_on: '2026-01-01' }]), '', 0],
      ['stderr', '', JSON.stringify({ error: 'invalid_request', note: payload }), 2],
    ] as const) {
      const admin = new Transcript(join(directory, 'admin-' + name));
      admin.record({
        scenario: 'E4', surface: 'admin', ms: 0, exit_code: code,
        request: { argv: ['admin', 'invite', 'list'] },
        response: { stdout, stderr, exit_code: code, signal: null },
      });
      assert.throws(() => walkTranscript(admin), /Leaf walk failed/);
    }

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
