// Each person's saved state (profile, theme, ticked and saved items) and their brief for each day.

export const KEEP_DAYS = 60;
const MAX_ITEMS_PER_DAY = 200;
const MAX_KEY = 300;
const MAX_TITLE = 300;
const MAX_STATE_BYTES = 256 * 1024;
const THEMES = ['focus', 'editorial', 'night'];
// How the brief itself is laid out: by topic (default), by time of day, or top three first.
export const LAYOUTS = ['sections', 'timeline', 'focus'];
// Day keys come from the browser: year-month-day, not zero-padded ("2026-12-9").
const DAY = /^(\d{4})-(\d{1,2})-(\d{1,2})$/;

const text = (v, max) => (typeof v === 'string' ? v.slice(0, max) : null);

function dayTime(key) {
  const m = DAY.exec(key);
  return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : NaN;
}

// Keeps only well-formed days from the last KEEP_DAYS days (and a day ahead, for time zones).
function cleanDays(map, cleanList, now) {
  if (!map || typeof map !== 'object' || Array.isArray(map)) return undefined;
  const oldest = now.getTime() - KEEP_DAYS * 864e5;
  const newest = now.getTime() + 2 * 864e5;
  const out = {};
  for (const [key, list] of Object.entries(map)) {
    const t = dayTime(key);
    if (!(t >= oldest && t <= newest) || !Array.isArray(list)) continue;
    out[key] = cleanList(list).slice(0, MAX_ITEMS_PER_DAY);
  }
  return out;
}

const cleanDone = (list) => [...new Set(list.map((k) => text(k, MAX_KEY)).filter(Boolean))];
const cleanSaved = (list) => list
  .filter((s) => s && typeof s === 'object' && text(s.key, MAX_KEY))
  .map((s) => ({ key: text(s.key, MAX_KEY), title: text(s.title, MAX_TITLE) ?? '', time: text(s.time, 40) }));

// The parts of a state update we accept, cleaned. Unknown fields are dropped.
export function cleanPatch(patch, now = new Date()) {
  const out = {};
  if (!patch || typeof patch !== 'object') return out;
  if (THEMES.includes(patch.theme)) out.theme = patch.theme;
  if (LAYOUTS.includes(patch.layout)) out.layout = patch.layout;
  if (patch.profile && typeof patch.profile === 'object') {
    const name = text(patch.profile.name, 60);
    const muse = text(patch.profile.muse, 20);
    out.profile = { ...(name !== null && { name }), ...(muse && /^[a-z]+$/.test(muse) && { muse }) };
  }
  if (typeof patch.onboarded === 'boolean') out.onboarded = patch.onboarded;
  const done = cleanDays(patch.done, cleanDone, now);
  if (done) out.done = done;
  const saved = cleanDays(patch.saved, cleanSaved, now);
  if (saved) out.saved = saved;
  return out;
}

// The guide is picked freely during first-time setup, locked when setup finishes, and can then be
// changed once every GUIDE_LOCK_DAYS days. profile.museChangedAt (set here only) holds the last lock.
export const GUIDE_LOCK_DAYS = 7;

export function guideUnlocksAt(state) {
  const at = Date.parse(state?.profile?.museChangedAt ?? '');
  return state?.onboarded && Number.isFinite(at) ? new Date(at + GUIDE_LOCK_DAYS * 864e5) : null;
}

export function layoutUnlocksAt(state) {
  const at = Date.parse(state?.layoutChangedAt ?? '');
  return Number.isFinite(at) ? new Date(at + GUIDE_LOCK_DAYS * 864e5) : null;
}

// Applies a cleaned patch: profile fields merge, ticked and saved days replace that day, old days drop off.
export function mergeState(current, patch, now = new Date()) {
  const base = current ?? {};
  const next = { ...base, ...patch };
  if (patch.profile) next.profile = { ...base.profile, ...patch.profile };
  const was = base.profile?.muse;
  const wanted = patch.profile?.muse;
  if (base.onboarded && wanted && was && wanted !== was) {
    const unlocks = guideUnlocksAt(base);
    if (unlocks && now < unlocks) next.profile.muse = was;
    else next.profile.museChangedAt = now.toISOString();
  }
  if (!base.onboarded && next.onboarded === true) next.profile = { ...next.profile, museChangedAt: now.toISOString() };
  // The brief layout follows the same weekly rule; the first change after setup is free.
  if (base.onboarded && patch.layout && patch.layout !== (base.layout ?? 'sections')) {
    const unlocks = layoutUnlocksAt(base);
    if (unlocks && now < unlocks) next.layout = base.layout ?? 'sections';
    else next.layoutChangedAt = now.toISOString();
  }
  for (const field of ['done', 'saved']) {
    const merged = { ...base[field], ...patch[field] };
    next[field] = cleanDays(merged, (l) => l, now) ?? {};
  }
  return next;
}

export function makeStore(pool) {
  return {
    // The saved state, or null for someone VEX hasn't seen before.
    async getState(userId) {
      const { rows } = await pool.query('select data from vex_state where user_id = $1', [userId]);
      return rows[0]?.data ?? null;
    },

    async putState(userId, patch, now = new Date()) {
      const clean = cleanPatch(patch, now);
      const client = await pool.connect();
      try {
        await client.query('begin');
        const { rows } = await client.query('select data from vex_state where user_id = $1 for update', [userId]);
        const next = mergeState(rows[0]?.data ?? null, clean, now);
        if (Buffer.byteLength(JSON.stringify(next)) > MAX_STATE_BYTES) {
          await client.query('rollback');
          const err = new Error('State too large');
          err.code = 'TOO_LARGE';
          throw err;
        }
        await client.query(
          `insert into vex_state (user_id, data) values ($1, $2)
           on conflict (user_id) do update set data = excluded.data, updated_at = now()`,
          [userId, next],
        );
        await client.query('commit');
        return next;
      } catch (err) {
        if (err.code !== 'TOO_LARGE') await client.query('rollback').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },

    // The brief saved for a day: { inputHash, payload, modelCalls }, or null.
    async getBrief(userId, day) {
      const { rows } = await pool.query(
        'select input_hash, payload, model_calls from vex_briefing where user_id = $1 and day = $2',
        [userId, day],
      );
      const r = rows[0];
      return r ? { inputHash: r.input_hash, payload: r.payload, modelCalls: r.model_calls } : null;
    },

    // Saved briefs before `beforeDay`, newest first: [{ day, payload }].
    async listBriefs(userId, beforeDay, limit = 30) {
      const { rows } = await pool.query(
        'select day, payload from vex_briefing where user_id = $1 and day < $2 order by day desc limit $3',
        [userId, beforeDay, limit],
      );
      return rows.map((r) => ({ day: r.day, payload: r.payload }));
    },

    // Deletes everyone's briefs (and usage counts) from before `beforeDay` (YYYY-MM-DD). Returns how many briefs went.
    async pruneBriefs(beforeDay) {
      const { rowCount } = await pool.query('delete from vex_briefing where day < $1', [beforeDay]);
      await pool.query('delete from vex_usage where day < $1', [beforeDay]);
      return rowCount;
    },

    // Counts one model call for the day, in one atomic step, unless the person is at `limit`.
    // Returns the new count, or null at the limit. Requests sent at the same time can't all slip under.
    async claimModelCall(userId, day, limit) {
      if (limit <= 0) return null;
      const { rows } = await pool.query(
        `insert into vex_usage (user_id, day, model_calls) values ($1, $2, 1)
         on conflict (user_id, day) do update set model_calls = vex_usage.model_calls + 1
         where vex_usage.model_calls < $3
         returning model_calls`,
        [userId, day, limit],
      );
      return rows[0]?.model_calls ?? null;
    },

    async putBrief(userId, day, { inputHash, payload, modelCalls }) {
      await pool.query(
        `insert into vex_briefing (user_id, day, input_hash, payload, model_calls) values ($1, $2, $3, $4, $5)
         on conflict (user_id, day) do update set input_hash = excluded.input_hash, payload = excluded.payload,
           model_calls = excluded.model_calls, updated_at = now()`,
        [userId, day, inputHash, payload, modelCalls],
      );
    },
  };
}
