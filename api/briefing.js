import { checkPassword, readBody } from '../lib/auth.js';
import { gatherToday } from '../lib/gather.js';
import { buildPrompt } from '../lib/prompt.js';
import { askModel, parseModelReply, rawEntries, rawEmails, forModel } from '../lib/model.js';
import { todayBounds } from '../lib/today.js';

export const config = { maxDuration: 60 };

export function makeBriefingHandler({ gather, ask, env, now }) {
  return async function handler(req, res) {
    if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST' });
    const body = readBody(req);
    if (!checkPassword(body.password, env.APP_PASSWORD)) {
      return res.status(401).json({ error: 'Wrong password.' });
    }
    const question = typeof body.question === 'string' ? body.question.trim() : '';
    if (!question) return res.status(400).json({ error: 'Type a question or use the default.' });
    if (question.length > 500) return res.status(400).json({ error: 'Keep the question under 500 characters.' });

    try {
      const when = now();
      const { items, emails = [], sources, school = { assignments: [], announcements: [] }, projects = null } = await gather(env, when);
      // Sections the model never touches ride along with every answer.
      const extra = { school, projects };
      if (!items.length && !emails.length) {
        return res.status(200).json({ status: 'empty', message: 'Nothing due or scheduled today.', sources, ...extra });
      }
      const fallback = () => res.status(200).json({
        status: 'model_error',
        message: "Couldn't build today's briefing. Here is the raw list:",
        entries: rawEntries(items),
        email: rawEmails(emails),
        sources,
        ...extra,
      });
      if (!env.OPENROUTER_API_KEY) return fallback();
      // Only spam tabs (Promotions, Social, Forums) and nothing due: no model needed.
      if (!items.length && !emails.some(forModel)) {
        return res.status(200).json({ status: 'ok', note: '', entries: [], email: rawEmails(emails), sources, ...extra });
      }

      let reply;
      try {
        const prompt = buildPrompt(question, items, todayBounds(when).dateKey, emails);
        reply = parseModelReply(await ask(prompt, env.OPENROUTER_API_KEY), items, emails);
      } catch (err) {
        console.error('briefing: model failed:', err.message);
        return fallback();
      }
      if (reply.offTopic) return res.status(200).json({ status: 'offtopic', message: reply.note || 'I only answer questions about your day.', sources, ...extra });
      if (!reply.entries.length && !(reply.email && reply.email.summary)) return fallback();
      return res.status(200).json({ status: 'ok', note: reply.note, entries: reply.entries, email: reply.email, sources, ...extra });
    } catch (err) {
      console.error('briefing: unexpected error:', err.message);
      return res.status(500).json({ error: "Couldn't build today's briefing." });
    }
  };
}

export default makeBriefingHandler({
  gather: gatherToday,
  ask: askModel,
  env: process.env,
  now: () => new Date(),
});
