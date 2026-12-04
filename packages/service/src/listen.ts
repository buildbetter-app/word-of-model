import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { CONTRACT_VERSION, SERVE_EVENTS, ServeListening, WomError, parseOutput } from '@wom/contract';
import type { ServiceConfig } from './config.ts';

const invalid = '{"error":"invalid_request"}';
const internal = '{"error":"internal"}';
const headers = {
  'Content-Type': 'application/json; charset=utf-8',
  'X-Content-Type-Options': 'nosniff',
  'Wom-Contract': String(CONTRACT_VERSION),
  'Cache-Control': 'no-store',
  'Connection': 'close',
};

function logRejectedFraming(): void {
  console.log('{"event":"http_framing_rejected"}');
}

function rejectFraming(outgoing: ServerResponse): void {
  outgoing.sendDate = false;
  outgoing.writeHead(400, { ...headers, 'Content-Length': Buffer.byteLength(invalid) }).end(invalid);
}

function bodyStream(incoming: IncomingMessage): ReadableStream<Uint8Array> {
  // An early size rejection must still be able to write the 413 response.
  const body = incoming.iterator({ destroyOnReturn: false });
  return new ReadableStream({
    async pull(controller) {
      const part = await body.next();
      if (part.done) controller.close();
      else controller.enqueue(part.value as Buffer);
    },
    async cancel() { await body.return?.(); },
  }, { highWaterMark: 0 });
}

type App = { fetch(request: Request, env?: unknown): Response | Promise<Response> };

function validTarget(incoming: IncomingMessage): boolean {
  const target = incoming.url;
  return target !== undefined && target.startsWith('/') && !target.includes('\\') &&
    (incoming.httpVersion !== '1.1' || incoming.headersDistinct.host !== undefined);
}

async function dispatch(app: App, incoming: IncomingMessage, outgoing: ServerResponse): Promise<void> {
  let request: Request;
  try {
    const method = incoming.method;
    const requestHeaders = new Headers();
    for (const [name, value] of Object.entries(incoming.headers)) {
      if (value !== undefined) requestHeaders.set(name, Array.isArray(value) ? value.join(', ') : value);
    }
    const cancellation = new AbortController();
    outgoing.once('close', () => {
      if (!outgoing.writableFinished) cancellation.abort();
    });
    const init = { method, headers: requestHeaders, signal: cancellation.signal };
    const hasBody = method !== 'GET' && method !== 'HEAD' &&
      (incoming.headers['content-length'] !== undefined || incoming.headers['transfer-encoding'] !== undefined);
    // Use a fixed authority for URL parsing. The app checks the original Host.
    const streaming = { ...init, body: hasBody ? bodyStream(incoming) : undefined, duplex: 'half' };
    request = new Request('http://localhost' + incoming.url, streaming);
  } catch {
    logRejectedFraming();
    rejectFraming(outgoing);
    return;
  }
  try {
    const response = await app.fetch(request, { incoming, outgoing });
    // All production responses are finite, including the one-event MCP SSE
    // exchange. Read before sending headers so a stream failure can fail closed.
    const body = response.body === null ? undefined : Buffer.from(await response.arrayBuffer());
    if (outgoing.writableEnded || outgoing.destroyed) return;
    const responseHeaders = Object.fromEntries(response.headers);
    if (body !== undefined) responseHeaders['content-length'] = String(body.byteLength);
    outgoing.writeHead(response.status, responseHeaders).end(body);
  } catch {
    if (outgoing.writableEnded || outgoing.destroyed) return;
    if (outgoing.headersSent) {
      outgoing.destroy();
      return;
    }
    outgoing.writeHead(500, headers).end(internal);
  }
}

export async function listen({ app, config }: {
  app: App;
  config: ServiceConfig;
}): Promise<{ host: string; port: number; close(): Promise<void> }> {
  return new Promise((resolve, reject) => {
    const bound = new WeakMap<Duplex, ServerResponse>();
    const rejected = new WeakSet<Duplex>();
    const handle = (incoming: IncomingMessage, outgoing: ServerResponse, expectContinue = false) => {
      if (!validTarget(incoming)) {
        logRejectedFraming();
        rejectFraming(outgoing);
        return;
      }
      if (expectContinue) outgoing.writeContinue();
      bound.set(incoming.socket, outgoing);
      outgoing.once('finish', () => {
        if (bound.get(incoming.socket) === outgoing) bound.delete(incoming.socket);
        if (!incoming.readableEnded) incoming.resume();
      });
      outgoing.on('error', () => outgoing.destroy());
      void dispatch(app, incoming, outgoing);
    };
    const server = createServer({
      requireHostHeader: false, headersTimeout: 5_000, requestTimeout: 10_000, connectionsCheckingInterval: 1_000,
    }, (incoming, outgoing) => handle(incoming, outgoing));
    server.on('checkContinue', (incoming, outgoing) => handle(incoming, outgoing, true));
    const rawRejection = [
      'HTTP/1.1 400 Bad Request', ...Object.entries(headers).map(([key, value]) => `${key}: ${value}`),
      `Content-Length: ${Buffer.byteLength(invalid)}`, '', invalid,
    ].join('\r\n');
    function rejectSocket(socket: Duplex): void {
      if (rejected.has(socket)) return;
      rejected.add(socket);
      logRejectedFraming();
      if (socket.writable) socket.end(rawRejection);
      else socket.destroy();
    }
    server.on('clientError', (_error, socket) => {
      const outgoing = bound.get(socket);
      if (outgoing === undefined) rejectSocket(socket);
      else if (outgoing.headersSent || outgoing.destroyed) socket.destroy();
      else rejectFraming(outgoing); // The in-flight app request owns its log entry.
    });
    server.on('checkExpectation', (_incoming, outgoing) => {
      logRejectedFraming();
      rejectFraming(outgoing);
    });
    server.on('connect', (_incoming, socket) => rejectSocket(socket));
    const bindError = () => reject(new WomError('internal'));
    server.once('error', bindError);
    server.listen(config.port, config.host, () => {
      server.off('error', bindError);
      const address = server.address();
      if (address === null || typeof address === 'string') {
        server.close();
        bindError();
        return;
      }
      const { address: host, port } = address;
      console.log(JSON.stringify(parseOutput(ServeListening, { event: SERVE_EVENTS.listening, host, port })));
      let closing: Promise<void> | undefined;
      resolve({
        host, port,
        close: () => closing ??= new Promise<void>((done, fail) => {
          server.close(err => err ? fail(new WomError('internal')) : done());
        }),
      });
    });
  });
}
