// Loaded before the offline CLI. Record attempts even when the caller catches the error.
import dgram from 'node:dgram';
import dns from 'node:dns';
import { appendFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';
import tls from 'node:tls';

const log = process.env.E2E_NETWORK_LOG;
if (!log) throw new Error('Missing network attempt log');

function block(kind) {
  return () => {
    appendFileSync(log, `${kind}\n`);
    throw new Error('network_disabled');
  };
}

net.Socket.prototype.connect = block('socket');
tls.connect = block('tls');
dgram.Socket.prototype.connect = block('dgram');
dgram.Socket.prototype.send = block('dgram');

const dnsMethod = /^(?:lookup|lookupService|resolve(?:[A-Z][A-Za-z0-9]*)?|reverse)$/;
for (const api of [dns, dns.promises, dns.Resolver.prototype, dns.promises.Resolver.prototype]) {
  // Resolver subclasses inherit some methods from the binding's base class.
  const names = new Set([...Object.getOwnPropertyNames(api), ...Object.getOwnPropertyNames(Object.getPrototypeOf(api) ?? {})]);
  for (const name of names) {
    if (dnsMethod.test(name) && typeof api[name] === 'function') api[name] = block('dns');
  }
}
syncBuiltinESMExports();
