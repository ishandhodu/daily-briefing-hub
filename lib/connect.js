// The OAuth details for each tool a person can connect, and helpers the connect routes share.
import { randomBytes } from 'node:crypto';
import { authBaseURL } from './accounts.js';
import { urlProblem, httpProblem, notCalendar } from './sources/ics.js';
import { fetchFeed, feedProblem, isPrivateHost } from './safe-fetch.js';

const TRELLO_API = 'https://api.trello.com/1';
const STATE_COOKIE = 'vex_connect_state';

export const todoist = {
  available: (env) => Boolean(env.TODOIST_CLIENT_ID && env.TODOIST_CLIENT_SECRET),
  authorizeUrl: (env, state) => `https://app.todoist.com/oauth/authorize?${new URLSearchParams({
    client_id: env.TODOIST_CLIENT_ID, scope: 'data:read', state,
  })}`,
  // Trades the one-time code from Todoist's redirect for the person's token.
  async exchange(env, code, fetchImpl = fetch) {
    const res = await fetchImpl('https://api.todoist.com/oauth/access_token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: env.TODOIST_CLIENT_ID, client_secret: env.TODOIST_CLIENT_SECRET, code }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.access_token) throw new Error(`Todoist token exchange: HTTP ${res.status}`);
    return body.access_token;
  },
  // Who the token belongs to, to show on the profile page. Null if Todoist doesn't say.
  async label(token, fetchImpl = fetch) {
    try {
      const res = await fetchImpl('https://api.todoist.com/api/v1/user', { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) return null;
      const u = await res.json();
      return typeof u.email === 'string' ? u.email : typeof u.full_name === 'string' ? u.full_name : null;
    } catch {
      return null;
    }
  },
};

export const trello = {
  available: (env) => Boolean(env.TRELLO_KEY),
  // Trello sends the browser back to returnUrl with the token in the address's #fragment.
  authorizeUrl: (env, returnUrl) => `https://trello.com/1/authorize?${new URLSearchParams({
    expiration: 'never', name: 'VEX', scope: 'read', response_type: 'token', callback_method: 'fragment',
    key: env.TRELLO_KEY, return_url: returnUrl,
  })}`,
  // The Trello username for a token, or null if Trello rejects it.
  async check(env, token, fetchImpl = fetch) {
    const res = await fetchImpl(`${TRELLO_API}/members/me?fields=username&key=${encodeURIComponent(env.TRELLO_KEY)}&token=${encodeURIComponent(token)}`);
    if (!res.ok) return null;
    const me = await res.json().catch(() => ({}));
    return typeof me.username === 'string' ? me.username : null;
  },
  async revoke(env, token, fetchImpl = fetch) {
    await fetchImpl(`${TRELLO_API}/tokens/${encodeURIComponent(token)}?key=${encodeURIComponent(env.TRELLO_KEY)}&token=${encodeURIComponent(token)}`, { method: 'DELETE' });
  },
};

// Canvas has no API keys for students, so people paste their private calendar feed link
// (Canvas: Calendar -> Calendar Feed). It is checked once here, then stored sealed like a token.
const NOT_CANVAS = "That isn't a Canvas calendar feed link. In Canvas open Calendar, then Calendar Feed, and copy the link";
export const canvas = {
  available: () => true,
  // { link, label } for a working feed link, or { error } in plain words.
  async check(raw, fetchImpl = fetch) {
    const text = typeof raw === 'string' ? raw.trim() : '';
    if (!text) return { error: 'Paste your Canvas calendar feed link.' };
    if (text.length > 1000) return { error: NOT_CANVAS };
    const bad = urlProblem(text);
    if (bad) return { error: bad };
    const link = text.replace(/^webcal:\/\//i, 'https://');
    const url = new URL(link);
    // Only a public host with Canvas's feed path: never an address on a private network.
    if (!/\/feeds\/calendars\/[^/]+\.ics$/i.test(url.pathname) || isPrivateHost(url.hostname)) return { error: NOT_CANVAS };
    const got = await fetchFeed(link, fetchImpl);
    if (!got.ok) return { error: got.problem === 'network' ? "Couldn't reach that link. Check it and try again." : feedProblem(got, httpProblem) };
    const page = notCalendar(got.text);
    if (page) return { error: page };
    return { link, label: url.hostname };
  },
};

// Any other calendar feed (Moodle, Blackboard, Brightspace, Apple, a published Outlook calendar,
// a school timetable): the same checks as Canvas, without Canvas's address pattern.
export const calendarLink = {
  available: () => true,
  async check(raw, fetchImpl = fetch) {
    const text = typeof raw === 'string' ? raw.trim() : '';
    if (!text) return { error: 'Paste your calendar feed link.' };
    if (text.length > 1000) return { error: 'That link is too long to be a calendar feed.' };
    const bad = urlProblem(text);
    if (bad) return { error: bad };
    const link = text.replace(/^webcal:\/\//i, 'https://');
    const url = new URL(link);
    if (isPrivateHost(url.hostname)) return { error: "That link can't be used. Copy the feed link from your calendar again" };
    const got = await fetchFeed(link, fetchImpl);
    if (!got.ok) return { error: got.problem === 'network' ? "Couldn't reach that link. Check it and try again." : feedProblem(got, httpProblem) };
    const page = notCalendar(got.text);
    if (page) return { error: page };
    return { link, label: url.hostname };
  },
};

// The site's address: the configured one, a preview's branch address, or the request's host locally.
export function siteUrl(env, req) {
  const base = authBaseURL(env);
  if (base) return base.replace(/\/+$/, '');
  return `http://${req.headers.host}`;
}

export function newState() {
  return randomBytes(18).toString('base64url');
}

// A short-lived cookie holding "provider.state", checked when the person comes back.
export function stateCookie(provider, state, secure) {
  return `${STATE_COOKIE}=${provider}.${state}; Path=/api; HttpOnly; SameSite=Lax; Max-Age=600${secure ? '; Secure' : ''}`;
}
export const clearStateCookie = `${STATE_COOKIE}=; Path=/api; HttpOnly; SameSite=Lax; Max-Age=0`;

export function stateMatches(req, provider, state) {
  if (typeof state !== 'string' || !state) return false;
  const cookies = String(req.headers.cookie || '').split(';').map((c) => c.trim());
  const value = cookies.find((c) => c.startsWith(`${STATE_COOKIE}=`))?.slice(STATE_COOKIE.length + 1);
  return value === `${provider}.${state}`;
}

export function redirect(res, location, cookie) {
  res.statusCode = 302;
  if (cookie) res.setHeader('Set-Cookie', cookie);
  res.setHeader('Location', location);
  res.end();
}
