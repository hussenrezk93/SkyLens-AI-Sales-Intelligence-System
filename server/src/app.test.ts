import assert from 'node:assert/strict';
import test, { after, before, describe } from 'node:test';
import { createApp } from './app.js';
import { env } from './config/env.js';
import { disconnectDatabase } from './db/prisma.js';
import { startTestServer, type TestClient } from './testing/http-client.js';

describe('HTTP foundation', () => {
  let client: TestClient;

  before(async () => {
    client = await startTestServer(createApp());
  });

  after(async () => {
    await client.close();
    await disconnectDatabase();
  });

  test('health endpoint reports ok inside the response envelope', async () => {
    const response = await client.get(`${env.API_PREFIX}/health`);

    assert.equal(response.status, 200);
    assert.equal(response.body.data.status, 'ok');
    assert.equal(response.body.data.environment, env.NODE_ENV);
    assert.ok(typeof response.body.data.uptimeSeconds === 'number');
  });

  test('legacy /api/status alias stays available for the existing UI', async () => {
    const response = await client.get('/api/status');

    assert.equal(response.status, 200);
    assert.equal(response.body.data.status, 'ok');
    assert.equal(response.body.data.apiPrefix, env.API_PREFIX);
  });

  test('every response carries a correlation id', async () => {
    const response = await client.get(`${env.API_PREFIX}/health`);
    assert.match(response.headers.get('x-request-id') ?? '', /^[0-9a-f-]{36}$/);
  });

  test('an inbound x-request-id is echoed back unchanged', async () => {
    const response = await client.get(`${env.API_PREFIX}/health`, { 'x-request-id': 'trace-123' });
    assert.equal(response.headers.get('x-request-id'), 'trace-123');
  });

  test('unknown API routes return a structured 404', async () => {
    const response = await client.get('/api/does-not-exist');

    assert.equal(response.status, 404);
    assert.equal(response.body.error.code, 'NOT_FOUND');
    assert.ok(response.body.requestId);
  });

  test('malformed JSON bodies fail validation instead of crashing', async () => {
    const response = await client.request('POST', `${env.API_PREFIX}/health`, '{ not json', {
      'content-type': 'application/json',
    });

    assert.equal(response.status, 400);
    assert.equal(response.body.error.code, 'VALIDATION_FAILED');
  });

  test('readiness confirms the database is reachable and reports its latency', async () => {
    const response = await client.get(`${env.API_PREFIX}/ready`);

    assert.equal(response.status, 200, `expected a reachable database: ${JSON.stringify(response.body)}`);
    assert.equal(response.body.data.status, 'ready');
    assert.equal(response.body.data.checks.database.ok, true);
    assert.ok(typeof response.body.data.checks.database.latencyMs === 'number');
  });

  test('the x-powered-by header is not disclosed', async () => {
    const response = await client.get(`${env.API_PREFIX}/health`);
    assert.equal(response.headers.get('x-powered-by'), null);
  });
});
