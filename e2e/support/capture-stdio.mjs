// Mirror wire bytes before the MCP client parses them. This is a test preload;
// it does not change what the client receives or depend on SDK internals.
import { appendFileSync } from 'node:fs';

const capture = process.env.E2E_STDOUT_CAPTURE;
if (!capture) throw new Error('Missing stdio capture path');
const write = process.stdout.write;
process.stdout.write = function (chunk, encoding, callback) {
  if (typeof chunk === 'string') appendFileSync(capture, chunk, typeof encoding === 'string' ? encoding : 'utf8');
  else appendFileSync(capture, chunk);
  return write.call(this, chunk, encoding, callback);
};
