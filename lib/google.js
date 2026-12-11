// Connecting a person's own Google Calendar, Gmail and Google Tasks (read-only), with the same Google OAuth
// client as sign-in. Each tool is its own grant, so people can share their calendar but not their mail.
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';

export const GOOGLE_TOOLS = {
  gcal: 'https://www.googleapis.com/auth/calendar.readonly',
  gmail: 'https://www.googleapis.com/auth/gmail.readonly',
  gtasks: 'https://www.googleapis.com/auth/tasks.readonly',
};
export const GOOGLE_TOOL_IDS = Object.keys(GOOGLE_TOOLS);

export const google = {
  available: (env) => Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET),

  // prompt=consent with access_type=offline makes Google hand out a refresh token every time.
  authorizeUrl: (env, tool, redirectUri, state, loginHint) => `${AUTH_URL}?${new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: `openid email ${GOOGLE_TOOLS[tool]}`,
    access_type: 'offline',
    prompt: 'consent',
    state,
    ...(loginHint ? { login_hint: loginHint } : {}),
  })}`,

  // Trades the one-time code for a refresh token. Google lets people untick a permission on its
  // consent screen, so the granted scopes are checked. Returns { refreshToken, email }.
  async exchange(env, tool, code, redirectUri, fetchImpl = fetch) {
    const res = await fetchImpl(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code, client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET,
        redirect_uri: redirectUri, grant_type: 'authorization_code',
      }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.refresh_token) throw new Error(`Google token exchange: HTTP ${res.status}`);
    if (!String(body.scope || '').split(' ').includes(GOOGLE_TOOLS[tool])) throw new Error('Google: permission not granted');
    return { refreshToken: body.refresh_token, email: emailFromIdToken(body.id_token) };
  },

  // A short-lived access token for one brief. Throws with code EXPIRED when the person has to
  // connect again (access removed, or a testing-mode token past its 7 days).
  async accessToken(env, refreshToken, fetchImpl = fetch) {
    const res = await fetchImpl(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        refresh_token: refreshToken, client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET,
        grant_type: 'refresh_token',
      }),
    });
    const body = await res.json().catch(() => ({}));
    if (res.ok && body.access_token) return body.access_token;
    const err = new Error(`Google token refresh: HTTP ${res.status}`);
    if (body.error === 'invalid_grant') err.code = 'EXPIRED';
    throw err;
  },

  async revoke(token, fetchImpl = fetch) {
    await fetchImpl(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(token)}`, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    });
  },
};

// The email in Google's id_token, which came straight from Google over HTTPS. Null if absent.
export function emailFromIdToken(idToken) {
  try {
    const payload = JSON.parse(Buffer.from(String(idToken).split('.')[1], 'base64url').toString('utf8'));
    return typeof payload.email === 'string' ? payload.email : null;
  } catch {
    return null;
  }
}

// Plain reasons for the Sources card when a Google read fails.
export function googleProblem(err, status) {
  if (err?.code === 'EXPIRED') return 'Google access ended. Connect it again on your profile';
  if (status === 401 || status === 403) return 'Google refused access. Connect it again on your profile';
  if (status) return `HTTP ${status}`;
  return 'Network error';
}
