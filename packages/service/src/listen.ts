import { createServer } from 'node:http';
import type { IncomingMessage, RequestListener, ServerOptions, ServerResponse } from 'node:http';
import { serve } from '@hono/node-server';
import { WomError } from '@wom/contract';
import type { ServiceConfig } from './config.ts';
import { authorityHostname } from './network.ts';

function createBoundServer<Req extends typeof IncomingMessage, Res extends typeof ServerResponse<InstanceType<Req>>>(
  optionsOrListener?: ServerOptions<Req, Res> | RequestListener<Req, Res>,
  listener?: RequestListener<Req, Res>,
) {
  const options = typeof optionsOrListener === 'function' ? {} : optionsOrListener ?? {};
  const dispatch = typeof optionsOrListener === 'function' ? optionsOrListener : listener;
  return createServer<Req, Res>({ ...options, headersTimeout: 5_000, requestTimeout: 10_000, connectionsCheckingInterval: 1_000 }, (incoming, outgoing) => {
    // The adapter builds a URL before the app sees the request. Give it a
    // parseable authority while the app checks the untouched headersDistinct.
    const hosts = incoming.headersDistinct.host;
    if (hosts?.length !== 1 || authorityHostname(hosts[0]) === null) incoming.headers.host = 'localhost';
    dispatch?.(incoming, outgoing);
  });
}

export async function listen({ app, config }: {
  app: { fetch(request: Request, env?: unknown): Response | Promise<Response> };
  config: ServiceConfig;
}): Promise<{ host: string; port: number; close(): Promise<void> }> {
  return new Promise((resolve, reject) => {
    const bindError = () => reject(new WomError('internal'));
    try {
      const server = serve({
        fetch: app.fetch,
        hostname: config.host,
        port: config.port,
        overrideGlobalObjects: false,
        createServer: createBoundServer,
      }, ({ address: host, port }) => {
        server.off('error', bindError);
        console.log(JSON.stringify({ event: 'listening', host, port }));
        let closing: Promise<void> | undefined;
        resolve({
          host, port,
          close: () => closing ??= new Promise<void>((done, fail) => {
            server.close((err) => err ? fail(new WomError('internal')) : done());
          }),
        });
      });
      server.once('error', bindError);
    } catch {
      bindError();
    }
  });
}
