import { checkPassword, readBody } from '../lib/auth.js';

export default function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST' });
  const { password } = readBody(req);
  if (!checkPassword(password, process.env.APP_PASSWORD)) {
    return res.status(401).json({ error: 'Wrong password.' });
  }
  return res.status(200).json({ ok: true });
}
