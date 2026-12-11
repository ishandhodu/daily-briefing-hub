// Each person's connected tools (Todoist, Trello, Google Calendar, Gmail, Canvas feed link, Outlook). Tokens are stored encrypted with a key derived
// from BETTER_AUTH_SECRET, so the database alone can't be used to read anyone's tools.
import { createCipheriv, createDecipheriv, randomBytes, hkdfSync } from 'node:crypto';

export const PROVIDERS = ['todoist', 'trello', 'gcal', 'gmail', 'canvas', 'outlook'];

function keyFrom(secret) {
  if (!secret) throw new Error('BETTER_AUTH_SECRET is not set');
  return Buffer.from(hkdfSync('sha256', secret, 'vex', 'vex-connection-tokens', 32));
}

export function seal(text, secret) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyFrom(secret), iv);
  const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64'), cipher.getAuthTag().toString('base64'), body.toString('base64')].join('.');
}

export function unseal(box, secret) {
  const [v, iv, tag, body] = String(box).split('.');
  if (v !== 'v1' || !iv || !tag || !body) throw new Error('Unknown token format');
  const decipher = createDecipheriv('aes-256-gcm', keyFrom(secret), Buffer.from(iv, 'base64'));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(body, 'base64')), decipher.final()]).toString('utf8');
}

export function makeConnections(pool, secret) {
  return {
    // What is connected, without tokens: [{ provider, label, since }].
    async list(userId) {
      const { rows } = await pool.query(
        'select provider, label, created_at from vex_connection where user_id = $1 order by provider', [userId]);
      return rows.map((r) => ({ provider: r.provider, label: r.label, since: new Date(r.created_at).toISOString() }));
    },

    // { todoist: token, trello: token } for the brief. A token that can't be opened is skipped.
    async tokens(userId) {
      const { rows } = await pool.query('select provider, token from vex_connection where user_id = $1', [userId]);
      const out = {};
      for (const r of rows) {
        try { out[r.provider] = unseal(r.token, secret); } catch { /* secret changed: the person reconnects */ }
      }
      return out;
    },

    async save(userId, provider, token, label = null) {
      await pool.query(
        `insert into vex_connection (user_id, provider, token, label) values ($1, $2, $3, $4)
         on conflict (user_id, provider) do update set token = excluded.token, label = excluded.label, created_at = now()`,
        [userId, provider, seal(token, secret), label],
      );
    },

    // Replaces the token of an existing connection (a service handed out a new one), keeping its label.
    async updateToken(userId, provider, token) {
      await pool.query('update vex_connection set token = $3 where user_id = $1 and provider = $2', [userId, provider, seal(token, secret)]);
    },

    // Removes a connection and returns its token (to revoke it with the service), or null.
    async remove(userId, provider) {
      const { rows } = await pool.query(
        'delete from vex_connection where user_id = $1 and provider = $2 returning token', [userId, provider]);
      if (!rows[0]) return null;
      try { return unseal(rows[0].token, secret); } catch { return null; }
    },
  };
}
