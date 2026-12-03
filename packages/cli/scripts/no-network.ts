import dns from 'node:dns';
import { appendFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';

const log = process.env.WOM_SMOKE_NETWORK_LOG;
if (log === undefined) throw new Error('missing_network_log');

function refuse(): never {
  appendFileSync(log!, 'attempt\n');
  throw new Error('network_disabled');
}

net.Socket.prototype.connect = refuse;
Object.defineProperty(dns, 'lookup', { value: refuse });
dns.promises.lookup = refuse;
syncBuiltinESMExports();
