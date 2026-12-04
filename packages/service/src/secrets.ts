import { createHash, randomBytes } from 'node:crypto';

export function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function mintId(prefix: 'rep' | 'rev'): string {
  return `${prefix}_${randomBytes(16).toString('hex')}`;
}

export function mintToken(): string {
  return `wom_${randomBytes(32).toString('hex')}`;
}

export function mintInvite(): string {
  return `inv_${randomBytes(16).toString('base64url')}`;
}
