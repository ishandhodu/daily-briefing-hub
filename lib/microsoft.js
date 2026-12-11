// Connecting a person's own Outlook calendar (read-only) through the Microsoft identity platform.
// The "common" endpoint takes both personal accounts (outlook.com, hotmail) and work or school
// accounts; a school can still require its IT admin to approve the app first.
const BASE = 'https://login.microsoftonline.com/common/oauth2/v2.0';
export const CALENDAR_SCOPE = 'https://graph.microsoft.com/Calendars.Read';
const SCOPES = `openid email offline_access ${CALENDAR_SCOPE}`;

function claims(idToken) {
  try {
    return JSON.parse(Buffer.from(String(idToken).split('.')[1], 'base64url').toString('utf8'));
  } catch {
    return {};
  }
}

async function tokenRequest(env, params, fetchImpl) {
  const res = await fetchImpl(`${BASE}/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: env.MS_CLIENT_ID, client_secret: env.MS_CLIENT_SECRET, scope: SCOPES, ...params }),
  });
  return { res, body: await res.json().catch(() => ({})) };
}

export const microsoft = {
  available: (env) => Boolean(env.MS_CLIENT_ID && env.MS_CLIENT_SECRET),

  authorizeUrl: (env, redirectUri, state) => `${BASE}/authorize?${new URLSearchParams({
    client_id: env.MS_CLIENT_ID,
    response_type: 'code',
    response_mode: 'query',
    redirect_uri: redirectUri,
    scope: SCOPES,
    prompt: 'select_account',
    state,
  })}`,

  // Trades the one-time code for a refresh token, checking calendar access was granted.
  // Returns { refreshToken, label } (label: the account's email, if Microsoft says).
  async exchange(env, code, redirectUri, fetchImpl = fetch) {
    const { res, body } = await tokenRequest(env, { code, redirect_uri: redirectUri, grant_type: 'authorization_code' }, fetchImpl);
    if (!res.ok || !body.refresh_token) throw new Error(`Microsoft token exchange: HTTP ${res.status}`);
    if (!/calendars\.read/i.test(String(body.scope || ''))) throw new Error('Microsoft: calendar permission not granted');
    const c = claims(body.id_token);
    const label = [c.email, c.preferred_username].find((v) => typeof v === 'string' && v.includes('@')) ?? null;
    return { refreshToken: body.refresh_token, label };
  },

  // An access token for one brief. Microsoft usually sends a new refresh token too; the caller
  // saves it so the connection keeps working. Throws with code EXPIRED when the person must reconnect.
  async accessToken(env, refreshToken, fetchImpl = fetch) {
    const { res, body } = await tokenRequest(env, { refresh_token: refreshToken, grant_type: 'refresh_token' }, fetchImpl);
    if (res.ok && body.access_token) return { accessToken: body.access_token, refreshToken: body.refresh_token || null };
    const err = new Error(`Microsoft token refresh: HTTP ${res.status}`);
    if (body.error === 'invalid_grant' || body.error === 'interaction_required') err.code = 'EXPIRED';
    throw err;
  },
};
