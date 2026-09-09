import type { Server } from 'node:http';
import type { Express } from 'express';

/** Minimal test client: boots the app on an ephemeral port and calls it over HTTP. */
export interface TestClient {
  request(method: string, path: string, body?: unknown, headers?: Record<string, string>): Promise<TestResponse>;
  get(path: string, headers?: Record<string, string>): Promise<TestResponse>;
  post(path: string, body?: unknown, headers?: Record<string, string>): Promise<TestResponse>;
  close(): Promise<void>;
}

export interface TestResponse {
  status: number;
  headers: Headers;
  body: any;
}

export async function startTestServer(app: Express): Promise<TestClient> {
  const server: Server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', () => resolve()));

  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('Test server has no TCP address');
  const base = `http://127.0.0.1:${address.port}`;

  const request = async (
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<TestResponse> => {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: body === undefined ? headers : { 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    });

    const text = await response.text();
    let parsed: unknown = text;
    try {
      parsed = text.length > 0 ? JSON.parse(text) : null;
    } catch {
      /* keep the raw text for assertions on non-JSON responses */
    }

    return { status: response.status, headers: response.headers, body: parsed };
  };

  return {
    request,
    get: (path, headers) => request('GET', path, undefined, headers),
    post: (path, body, headers) => request('POST', path, body, headers),
    close: () => new Promise<void>(resolve => server.close(() => resolve())),
  };
}
