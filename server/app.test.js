import test from 'node:test';
import assert from 'node:assert/strict';
import { app } from './app.js';

test('status API responds and unknown API routes remain JSON 404s', async () => {
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const response = await fetch(`${base}/api/status`);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).status, 'ok');
    const missing = await fetch(`${base}/api/missing`);
    assert.equal(missing.status, 404);
    assert.deepEqual(await missing.json(), { error: 'API endpoint not found' });
  } finally { await new Promise(resolve => server.close(resolve)); }
});
