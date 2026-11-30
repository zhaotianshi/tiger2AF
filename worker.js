import { DurableObject } from 'cloudflare:workers';
import { handleAPI } from './src/api.js';

export class TigerVault extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec('CREATE TABLE IF NOT EXISTS vault (id INTEGER PRIMARY KEY, value TEXT NOT NULL)');
  }

  read() {
    return this.sql.exec('SELECT value FROM vault WHERE id = 1').toArray()[0]?.value ?? null;
  }

  write(previous, value) {
    const cursor = previous === null
      ? this.sql.exec('INSERT OR IGNORE INTO vault (id, value) VALUES (1, ?)', value)
      : this.sql.exec('UPDATE vault SET value = ? WHERE id = 1 AND value = ?', value, previous);
    return cursor.rowsWritten === 1;
  }
}

export default {
  async fetch(request, env) {
    if (!new URL(request.url).pathname.startsWith('/api/')) {
      return new Response('Not Found', { status: 404 });
    }

    const vault = (key) => env.VAULTS.get(env.VAULTS.idFromName(key));
    return handleAPI(request, env, {
      read: (key) => vault(key).read(),
      write: (key, previous, value) => vault(key).write(previous, value),
    });
  },
};
