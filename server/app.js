import express from 'express';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));
app.get('/api/status', (_request, response) => {
  response.json({ application: 'AI Sales Intelligence', status: 'ok', framework: 'Node.js + Express', runtime: process.version });
});
app.use('/api', (_request, response) => response.status(404).json({ error: 'API endpoint not found' }));

const dist = fileURLToPath(new URL('../dist/', import.meta.url));
if (existsSync(path.join(dist, 'index.html'))) {
  app.use(express.static(dist));
  app.get('/{*path}', (request, response, next) => {
    if (path.extname(request.path)) return next();
    response.sendFile(path.join(dist, 'index.html'));
  });
}
app.use((_request, response) => response.status(404).json({ error: 'Not found' }));
