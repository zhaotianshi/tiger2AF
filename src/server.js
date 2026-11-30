import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { handleAPI } from './api.js';

const app = express();
app.disable('x-powered-by');
const PORT = process.env.PORT || 3000;
const DB_PATH = process.env.DB_PATH || './data/2fa.db';
const assets = fileURLToPath(new URL('../public/', import.meta.url));

fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.exec('CREATE TABLE IF NOT EXISTS data_store (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)');

const readRecord = db.prepare('SELECT value FROM data_store WHERE key = ?');
const createRecord = db.prepare('INSERT OR IGNORE INTO data_store (key, value, updated_at) VALUES (?, ?, ?)');
const replaceRecord = db.prepare('UPDATE data_store SET value = ?, updated_at = ? WHERE key = ? AND value = ?');
const storage = {
  read(key) {
    return readRecord.get(key)?.value ?? null;
  },
  write(key, previous, value) {
    const now = Date.now();
    return (previous === null
      ? createRecord.run(key, value, now)
      : replaceRecord.run(value, now, key, previous)).changes === 1;
  },
};

app.get('/health', (_req, res) => res.json({ status: 'ok', timestamp: Date.now() }));
app.use('/api', express.raw({ type: () => true, limit: '2mb' }), async (req, res, next) => {
  try {
    const request = new Request('http://localhost' + req.originalUrl, {
      method: req.method,
      headers: new Headers(req.headers),
      body: req.method === 'GET' || req.method === 'HEAD' ? undefined : req.body,
    });
    const response = await handleAPI(request, process.env, storage);
    for (const [name, value] of response.headers) {
      if (name !== 'set-cookie') res.setHeader(name, value);
    }
    const cookies = response.headers.getSetCookie();
    if (cookies.length) res.setHeader('Set-Cookie', cookies);
    res.status(response.status).send(Buffer.from(await response.arrayBuffer()));
  } catch (error) {
    next(error);
  }
});

app.use(express.static(assets, { setHeaders: (response) => response.setHeader('X-Content-Type-Options', 'nosniff') }));
app.use('/api', (error, _req, res, _next) => {
  res.setHeader('Cache-Control', 'no-store');
  res.status(error.status === 413 ? 413 : 500).json({ error: error.status === 413 ? 'Vault too large' : 'Internal error' });
});

const server = app.listen(PORT, () => console.log('tiger2AF listening on port ' + PORT));
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => server.close(() => db.close()));
}
