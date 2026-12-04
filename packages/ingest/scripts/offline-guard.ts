import dns from 'node:dns';
import { appendFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';

const log = process.env.WOM_SOCKET_ATTEMPTS;
if (log === undefined) throw new Error('missing_attempt_log');
const refuse = (): never => {
  appendFileSync(log, 'attempt\n');
  throw new Error('network_forbidden');
};
for (const endpoint of [dns, dns.promises, dns.Resolver.prototype, dns.promises.Resolver.prototype]) {
  for (const key of Object.keys(endpoint)) {
    if (key === 'lookup' || key === 'lookupService' || key === 'reverse' || key.startsWith('resolve')) {
      Object.defineProperty(endpoint, key, { configurable: true, writable: true, value: refuse });
    }
  }
}
net.Socket.prototype.connect = refuse;
globalThis.fetch = refuse;
syncBuiltinESMExports();
