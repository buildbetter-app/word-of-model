import { randomBytes } from 'node:crypto';
import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import type { Stats } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';

import { ClientConfig as Config, ClientCredential as Credential, ServiceUrl, upgradeStoredId, WomError } from '@wom/contract';
import type { UrlSource } from '@wom/contract';
// Only the user's existing private credential file can supply pre-release values.
function upgradeCredential(value: unknown): unknown {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return value;
  const { token, reporter_id, ...rest } = value as Record<string, unknown>;
  if (typeof token !== 'string' || !/^wom_[A-Za-z0-9_-]{43}$/.test(token)) return value;
  const raw = Buffer.from(token.slice(4), 'base64url');
  if (raw.toString('base64url') !== token.slice(4)) return value;
  return { ...rest, token: `wom_${raw.toString('hex')}`, reporter_id: upgradeStoredId(reporter_id) };
}

type FileName = 'config.json' | 'credentials.json';

export function serviceOrigin(value: string): string {
  const parsed = ServiceUrl.safeParse(value);
  if (!parsed.success) throw new WomError('insecure_service_url');
  return new URL(parsed.data).origin;
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

function requirePrivateMode(stat: Stats, mode: number): void {
  // Windows does not expose POSIX modes or uids. Still require a regular file
  // or directory there, and ask for the private mode when creating it.
  if (process.platform !== 'win32' && ((stat.mode & 0o7777) !== mode || stat.uid !== process.getuid?.())) {
    throw new WomError('invalid_request');
  }
}

export class ClientFiles {
  get directory(): string {
    const home = homedir();
    if (!isAbsolute(home)) throw new WomError('invalid_request');
    return join(home, '.config', 'wom');
  }

  configuredOrigin(): string | null {
    const value = this.#read('config.json');
    if (value === undefined) return null;
    const parsed = Config.safeParse(value);
    if (!parsed.success) {
      if (parsed.error.issues.every((issue) => issue.path[0] === 'url')) {
        throw new WomError('insecure_service_url');
      }
      throw new WomError('invalid_request');
    }
    return parsed.data.url === undefined ? null : new URL(parsed.data.url).origin;
  }

  resolveOrigin(flag: string | undefined, env: string | undefined): { origin: string | null; source: UrlSource } {
    if (flag !== undefined) return { origin: serviceOrigin(flag), source: 'flag' };
    if (env !== undefined) return { origin: serviceOrigin(env), source: 'env' };
    const origin = this.configuredOrigin();
    return { origin, source: origin === null ? 'none' : 'config' };
  }

  setOrigin(origin: string): void {
    this.configuredOrigin(); // Refuse to replace a malformed config.
    this.#write('config.json', { url: serviceOrigin(origin) });
  }

  unsetOrigin(): void {
    if (this.configuredOrigin() !== null) this.#write('config.json', {});
  }

  credential(origin: string): Credential | undefined {
    return this.#credentials().get(origin);
  }

  setCredential(origin: string, credential: Credential): void {
    const credentials = this.#credentials();
    credentials.set(origin, credential);
    this.#write('credentials.json', Object.fromEntries(credentials));
  }

  removeCredential(origin: string): void {
    const credentials = this.#credentials();
    if (credentials.delete(origin)) this.#write('credentials.json', Object.fromEntries(credentials));
  }

  #credentials(): Map<string, Credential> {
    const value = this.#read('credentials.json');
    const credentials = new Map<string, Credential>();
    if (value === undefined) return credentials;
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      throw new WomError('invalid_request');
    }
    // Check every own key ourselves: a record parser could skip __proto__.
    for (const [key, entry] of Object.entries(value)) {
      const url = ServiceUrl.safeParse(key);
      const credential = Credential.safeParse(upgradeCredential(entry));
      if (!url.success || new URL(url.data).origin !== key || !credential.success) {
        throw new WomError('invalid_request');
      }
      credentials.set(key, credential.data);
    }
    return credentials;
  }

  #checkDirectory(): void {
    const stat = lstatSync(this.directory);
    if (!stat.isDirectory()) throw new WomError('invalid_request');
    requirePrivateMode(stat, 0o700);
  }

  #read(name: FileName): unknown {
    try {
      this.#checkDirectory();
      const path = join(this.directory, name);
      if (!lstatSync(path).isFile()) throw new WomError('invalid_request');
      const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
      try {
        const stat = fstatSync(fd);
        if (!stat.isFile()) throw new WomError('invalid_request');
        requirePrivateMode(stat, 0o600);
        return JSON.parse(readFileSync(fd, 'utf8')) as unknown;
      } finally {
        closeSync(fd);
      }
    } catch (error) {
      if (isMissing(error)) return undefined;
      throw new WomError('invalid_request');
    }
  }

  #write(name: FileName, value: object): void {
    const temp = join(this.directory, `.${name}.${randomBytes(16).toString('hex')}`);
    let created = false;
    try {
      mkdirSync(this.directory, { recursive: true, mode: 0o700 });
      this.#checkDirectory();
      const fd = openSync(temp, 'wx', 0o600);
      created = true;
      try {
        if (process.platform !== 'win32') fchmodSync(fd, 0o600);
        writeFileSync(fd, `${JSON.stringify(value)}\n`);
      } finally {
        closeSync(fd);
      }
      // Replace the directory entry only once the whole new document is written.
      renameSync(temp, join(this.directory, name));
      created = false;
    } catch {
      throw new WomError('invalid_request');
    } finally {
      if (created) {
        try { unlinkSync(temp); } catch { /* Already private; don't mask the error. */ }
      }
    }
  }
}
