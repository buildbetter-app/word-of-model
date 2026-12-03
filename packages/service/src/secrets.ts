import { createHash, randomBytes, randomInt } from 'node:crypto';

const ID_ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz';

export function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function mintId(prefix: 'rep' | 'rev'): string {
  let id = `${prefix}_`;
  for (let i = 0; i < 20; i++) id += ID_ALPHABET.charAt(randomInt(ID_ALPHABET.length));
  return id;
}

export function mintToken(): string {
  return `wom_${randomBytes(32).toString('base64url')}`;
}

export function mintInvite(): string {
  return `inv_${randomBytes(16).toString('base64url')}`;
}
