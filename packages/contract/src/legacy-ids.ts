// Offline upgrade of pre-release storage. The old spellings are not wire values.
export function upgradeStoredId(value: unknown): string | undefined {
  if (typeof value !== 'string' || !/^(?:rep|rev)_[0-9a-z]{20}$/.test(value)) return;
  const digits = value.slice(4);
  let n = 0n;
  for (const digit of digits) n = n * 36n + BigInt(Number.parseInt(digit, 36));
  return value.slice(0, 4) + n.toString(16).padStart(32, '0');
}

export function priorStoredId(value: string): string | undefined {
  const digits = BigInt(`0x${value.slice(4)}`).toString(36);
  if (digits.length <= 20) return value.slice(0, 4) + digits.padStart(20, '0');
}
