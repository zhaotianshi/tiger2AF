import { createRemoteJWKSet, EncryptJWT, jwtDecrypt, jwtVerify, SignJWT } from 'jose';

const GOOGLE_KEYS = createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'));
const GOOGLE_AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN = 'https://oauth2.googleapis.com/token';
const CALLBACK = '/api/auth/google/callback';
const SESSION_AGE = 7 * 24 * 60 * 60;
const FLOW_AGE = 10 * 60;
const SESSION_COOKIE = 'tiger2af_session';
const FLOW_COOKIE = 'tiger2af_oauth';
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

function json(body, status = 200) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

function redirect(location, cookies = []) {
  const headers = new Headers({
    Location: location,
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
  });
  for (const cookie of cookies) headers.append('Set-Cookie', cookie);
  return new Response(null, { status: 303, headers });
}

function normalizedEmail(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function settingsFrom(env) {
  const { APP_ORIGIN, GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, SESSION_SECRET, GOOGLE_ALLOWED_EMAIL } = env;
  if (!APP_ORIGIN || !GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET || !SESSION_SECRET) return null;
  if (!/^[a-fA-F0-9]{64}$/.test(SESSION_SECRET)) return null;
  const allowedEmail = normalizedEmail(GOOGLE_ALLOWED_EMAIL);
  if (GOOGLE_ALLOWED_EMAIL !== undefined && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(allowedEmail)) return null;

  let url;
  try {
    url = new URL(APP_ORIGIN);
  } catch {
    return null;
  }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.href !== url.origin + '/' || (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:'))) {
    return null;
  }
  return {
    origin: url.origin,
    secure: url.protocol === 'https:',
    clientId: GOOGLE_CLIENT_ID,
    clientSecret: GOOGLE_CLIENT_SECRET,
    allowedEmail,
    key: Uint8Array.from(SESSION_SECRET.match(/../g), (pair) => parseInt(pair, 16)),
  };
}

function secureCookie(settings, name, value, maxAge, path = '/') {
  return name + '=' + value + '; Path=' + path + '; Max-Age=' + maxAge
    + '; HttpOnly; SameSite=Lax' + (settings.secure ? '; Secure' : '');
}

function readCookie(request, name) {
  const prefix = name + '=';
  return request.headers.get('Cookie')?.split(';').map((part) => part.trim())
    .find((part) => part.startsWith(prefix))?.slice(prefix.length);
}

function randomValue() {
  return crypto.randomUUID() + crypto.randomUUID();
}

async function startGoogle(settings) {
  const state = randomValue();
  const nonce = randomValue();
  const verifier = randomValue();
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  const challenge = btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
  const flow = await new EncryptJWT({ state, nonce, verifier })
    .setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
    .setAudience(settings.origin + CALLBACK)
    .setExpirationTime(Math.floor(Date.now() / 1000) + FLOW_AGE)
    .encrypt(settings.key);

  const location = new URL(GOOGLE_AUTH);
  location.search = new URLSearchParams({
    client_id: settings.clientId,
    redirect_uri: settings.origin + CALLBACK,
    response_type: 'code',
    scope: 'openid email',
    prompt: 'select_account',
    state,
    nonce,
    code_challenge: challenge,
    code_challenge_method: 'S256',
  }).toString();
  return redirect(location.href, [secureCookie(settings, FLOW_COOKIE, flow, FLOW_AGE, CALLBACK)]);
}

async function finishGoogle(request, url, settings) {
  const clearFlow = secureCookie(settings, FLOW_COOKIE, '', 0, CALLBACK);
  const fail = (error) => redirect('/?auth=' + error, [clearFlow]);
  try {
    const flowCookie = readCookie(request, FLOW_COOKIE);
    if (!flowCookie) return fail('expired');
    const { payload: flow } = await jwtDecrypt(flowCookie, settings.key, {
      audience: settings.origin + CALLBACK,
      keyManagementAlgorithms: ['dir'],
      contentEncryptionAlgorithms: ['A256GCM'],
      requiredClaims: ['exp'],
    });
    if (url.searchParams.get('state') !== flow.state) return fail('expired');
    if (url.searchParams.has('error')) return fail('cancelled');
    const code = url.searchParams.get('code');
    if (!code) return fail('expired');

    const tokenResponse = await fetch(GOOGLE_TOKEN, {
      method: 'POST',
      body: new URLSearchParams({
        code,
        client_id: settings.clientId,
        client_secret: settings.clientSecret,
        redirect_uri: settings.origin + CALLBACK,
        grant_type: 'authorization_code',
        code_verifier: flow.verifier,
      }),
      signal: AbortSignal.timeout(10000),
    });
    if (!tokenResponse.ok) return fail('failed');

    const { id_token: idToken } = await tokenResponse.json();
    const { payload } = await jwtVerify(idToken, GOOGLE_KEYS, {
      issuer: ['https://accounts.google.com', 'accounts.google.com'],
      audience: settings.clientId,
      algorithms: ['RS256'],
      requiredClaims: ['sub', 'nonce', 'iat', 'exp'],
      maxTokenAge: '10 minutes',
      clockTolerance: 60,
    });
    if (payload.nonce !== flow.nonce || (payload.azp && payload.azp !== settings.clientId)) {
      return fail('failed');
    }
    if (typeof payload.sub !== 'string' || !payload.sub || payload.sub.length > 255) return fail('failed');

    const email = payload.email_verified === true && typeof payload.email === 'string' ? payload.email : '';
    if (settings.allowedEmail && normalizedEmail(email) !== settings.allowedEmail) return fail('restricted');
    const session = await new SignJWT({ email })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer('tiger2AF')
      .setAudience(settings.origin)
      .setSubject(payload.sub)
      .setIssuedAt()
      .setExpirationTime(Math.floor(Date.now() / 1000) + SESSION_AGE)
      .sign(settings.key);
    return redirect('/', [clearFlow, secureCookie(settings, SESSION_COOKIE, session, SESSION_AGE)]);
  } catch {
    return fail('failed');
  }
}

async function readSession(request, settings) {
  try {
    const token = readCookie(request, SESSION_COOKIE);
    if (!token) return null;
    const { payload } = await jwtVerify(token, settings.key, {
      issuer: 'tiger2AF',
      audience: settings.origin,
      algorithms: ['HS256'],
      requiredClaims: ['exp', 'sub'],
    });
    if (settings.allowedEmail && normalizedEmail(payload.email) !== settings.allowedEmail) return null;
    return { id: payload.sub, email: payload.email, expiresAt: payload.exp * 1000 };
  } catch {
    return null;
  }
}

async function dataRoute(request, storage, session) {
  const key = 'google:' + session.id;
  const raw = await storage.read(key);
  const current = raw === null ? null : JSON.parse(raw);
  if (request.method === 'GET') return json({ vault: current });

  const type = request.headers.get('Content-Type')?.split(';')[0].trim();
  if (type !== 'application/json') return json({ error: 'Expected JSON' }, 415);
  const text = await request.text();
  if (text.length > 2_000_000) return json({ error: 'Vault too large' }, 413);
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return json({ error: 'Invalid JSON' }, 400);
  }
  if (typeof body?.salt !== 'string' || body.salt.length !== 24 || !BASE64.test(body.salt)
      || atob(body.salt).length !== 16 || typeof body.data !== 'string' || body.data.length < 40
      || body.data.length % 4 !== 0 || !BASE64.test(body.data)
      || (body.revision !== null && typeof body.revision !== 'string')) {
    return json({ error: 'Invalid vault' }, 400);
  }
  if (body.revision !== (current?.revision ?? null) || (current && body.salt !== current.salt)) {
    return json({ error: 'Vault changed' }, 409);
  }

  const vault = { salt: body.salt, data: body.data, revision: crypto.randomUUID(), updatedAt: Date.now() };
  if (!await storage.write(key, raw, JSON.stringify(vault))) return json({ error: 'Vault changed' }, 409);
  return json({ vault });
}

export async function handleAPI(request, env, storage) {
  const url = new URL(request.url);
  const settings = settingsFrom(env);
  const path = url.pathname;
  const method = request.method;

  if (path === '/api/time' && method === 'GET') return json({ unixMs: Date.now() });
  if (path === '/api/auth/session' && method === 'GET') {
    return json({ configured: Boolean(settings), account: settings ? await readSession(request, settings) : null });
  }
  if (!settings) return json({ error: 'Google sign-in is not configured' }, 503);
  if (method !== 'GET' && request.headers.get('Origin') !== settings.origin) {
    return json({ error: 'Invalid origin' }, 403);
  }

  try {
    if (path === '/api/auth/google' && method === 'GET') return await startGoogle(settings);
    if (path === CALLBACK && method === 'GET') return await finishGoogle(request, url, settings);
    if (path === '/api/auth/logout' && method === 'POST') {
      return new Response(null, {
        status: 204,
        headers: { 'Cache-Control': 'no-store', 'Set-Cookie': secureCookie(settings, SESSION_COOKIE, '', 0) },
      });
    }
    if (path === '/api/data') {
      const session = await readSession(request, settings);
      if (!session) return json({ error: 'Sign in with Google' }, 401);
      if (method !== 'GET' && method !== 'PUT') return json({ error: 'Method not allowed' }, 405);
      if (request.headers.get('X-Vault-Account') !== session.id) {
        return json({ error: 'Google account changed' }, 401);
      }
      return await dataRoute(request, storage, session);
    }
    return json({ error: 'Not found' }, 404);
  } catch (error) {
    console.error('tiger2AF API request failed:', error.name);
    return json({ error: 'Internal error' }, 500);
  }
}
