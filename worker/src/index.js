import { accessTokenFromRefreshToken, ConnectionExpiredError, exchangeAuthorizationCode } from './google.js';
import { shortNames } from '../../site/names.js';
import { appendComment, COMMENTS_PER_HOUR, validatedComment } from './comments.js';
import { RateLimitedError, readTeamSheet, SheetGoneError } from './sheetsReader.js';
import { decryptToken, encryptToken, newTeamSlug } from './tokens.js';

const API_VERSION = 9;
const FRESH_READ_SECONDS = 15;
const STALE_READ_SECONDS = 3600;
const RATE_LIMIT_COOLDOWN_SECONDS = 60;
const TEAM_ROUTE = /^\/api\/team\/([a-z0-9]{12})(\/comment)?$/;
const CAPTAIN_ROUTE = /^\/api\/team\/([a-z0-9]{12})\/captain$/;
const FRESH_ROUTE = /^\/api\/team\/([a-z0-9]{12})\/fresh$/;
const INVITE_ROUTE = /^\/api\/team\/([a-z0-9]{12})\/(invite|join)$/;
const SHEETS_ROUTE = /^\/api\/team\/([a-z0-9]{12})\/sheets$/;
const CAPTAINS_ROUTE = /^\/api\/team\/([a-z0-9]{12})\/captains(?:\/(remove|add))?$/;
const SHEETS_ADDRESS = 'https://sheets.googleapis.com/v4/spreadsheets';
const EDITOR_ROLES = ['owner', 'organizer', 'fileOrganizer', 'writer'];
const EDITOR_CHECK_SECONDS = 300;
const DRIVE_FILES_ADDRESS = 'https://www.googleapis.com/drive/v3/files';
const DRIVE_ABOUT_ADDRESS = 'https://www.googleapis.com/drive/v3/about';
const INVITE_SECONDS = 7 * 24 * 3600;
const INVITE_CODE = /^[a-z0-9]{20}$/;
const INVITE_GONE_MESSAGE = 'This invite link was already used or has expired. Ask your captain for a new one';

const UNKNOWN_TEAM_MESSAGE = 'This team link is not recognized. Ask your captain for a new one';

class UnknownTeamError extends Error {}

class SignInRejectedError extends Error {}

function corsHeaders(request, environment) {
  const allowedOrigins = environment.ALLOWED_ORIGINS.split(',');
  const requestOrigin = request.headers.get('Origin');
  return {
    'Access-Control-Allow-Origin': allowedOrigins.includes(requestOrigin) ? requestOrigin : allowedOrigins[0],
    'Access-Control-Allow-Headers': 'Content-Type',
    Vary: 'Origin',
  };
}

function jsonResponse(body, status, request, environment) {
  return new Response(JSON.stringify({ apiVersion: API_VERSION, ...body }), {
    status,
    headers: { 'Content-Type': 'application/json', ...corsHeaders(request, environment) },
  });
}

async function loadTeam(slug, environment) {
  const stored = await environment.TEAMS.get(`team:${slug}`, 'json');
  if (stored === null) throw new UnknownTeamError(UNKNOWN_TEAM_MESSAGE);
  const refreshToken = await decryptToken(stored.refreshToken, environment.TOKEN_ENCRYPTION_KEY);
  return { spreadsheetId: stored.spreadsheetId, accessToken: await accessTokenFromRefreshToken(refreshToken, environment) };
}

async function forgetTeamIfSheetGone(slug, error, environment) {
  if (error instanceof SheetGoneError) await environment.TEAMS.delete(`team:${slug}`);
  throw error;
}

function cacheKey(kind, slug) {
  return new Request(`https://cache.invalid/${kind}/${slug}`);
}

async function cachedJson(key) {
  const hit = await caches.default.match(key);
  return hit === undefined ? undefined : hit.json();
}

function cacheJson(context, key, value, seconds) {
  context.waitUntil(caches.default.put(key, new Response(JSON.stringify(value), { headers: { 'Cache-Control': `max-age=${seconds}` } })));
}

async function readFromGoogle(slug, environment, context) {
  try {
    const { spreadsheetId, accessToken } = await loadTeam(slug, environment);
    const payload = { ...(await readTeamSheet(accessToken, spreadsheetId)), readAt: new Date().toISOString() };
    const publicPayload = withShortNames(payload);
    cacheJson(context, cacheKey('team', slug), publicPayload, FRESH_READ_SECONDS);
    cacheJson(context, cacheKey('stale', slug), publicPayload, STALE_READ_SECONDS);
    cacheJson(context, cacheKey('captain', slug), payload, FRESH_READ_SECONDS);
    return payload;
  } catch (error) {
    if (error instanceof RateLimitedError) cacheJson(context, cacheKey('cooldown', slug), true, RATE_LIMIT_COOLDOWN_SECONDS);
    return forgetTeamIfSheetGone(slug, error, environment);
  }
}

async function publicTeamPayload(slug, environment, context) {
  const fresh = await cachedJson(cacheKey('team', slug));
  if (fresh !== undefined) return fresh;
  const lastGood = await cachedJson(cacheKey('stale', slug));
  if (await cachedJson(cacheKey('cooldown', slug)) !== undefined) {
    if (await environment.TEAMS.get(`team:${slug}`) === null) throw new UnknownTeamError(UNKNOWN_TEAM_MESSAGE);
    if (lastGood === undefined) throw new RateLimitedError();
    return lastGood;
  }
  try {
    return withShortNames(await readFromGoogle(slug, environment, context));
  } catch (error) {
    if (!(error instanceof RateLimitedError) || lastGood === undefined) throw error;
    return lastGood;
  }
}

async function captainTeamPayload(slug, fromCache, environment, context) {
  if (fromCache) {
    const recent = await cachedJson(cacheKey('captain', slug));
    if (recent !== undefined) return recent;
  }
  if (await cachedJson(cacheKey('cooldown', slug)) !== undefined) throw new RateLimitedError();
  return readFromGoogle(slug, environment, context);
}

function withShortNames(payload) {
  const shortNameOf = shortNames(payload.lineups.flatMap((lineup) => lineup.players.map((player) => player.name)));
  const shortenedLineup = (lineup) => ({ ...lineup, players: lineup.players.map((player) => ({ ...player, name: shortNameOf.get(player.name.trim()) })) });
  return { ...payload, lineups: payload.lineups.map(shortenedLineup) };
}

async function allowThisHour(kind, slug, limit) {
  const hour = Math.floor(Date.now() / 3600000);
  const counterKey = new Request(`https://cache.invalid/${kind}/${slug}/${hour}`);
  const used = Number(await (await caches.default.match(counterKey))?.text() ?? 0);
  if (used >= limit) return false;
  await caches.default.put(counterKey, new Response(String(used + 1), { headers: { 'Cache-Control': 'max-age=3600' } }));
  return true;
}

const PENDING_SIGN_IN_SECONDS = 3600;

async function signIn(request, environment) {
  const { code } = await request.json();
  if (typeof code !== 'string' || code === '') throw new Error('Missing sign-in code');
  const tokens = await exchangeAuthorizationCode(code, environment);
  if (tokens.refresh_token === undefined) throw new Error('Google did not return a long-lived sign-in. Remove the app at myaccount.google.com/permissions and try again');
  const pendingId = newTeamSlug();
  const refreshToken = await encryptToken(tokens.refresh_token, environment.TOKEN_ENCRYPTION_KEY);
  await environment.TEAMS.put(`pending:${pendingId}`, refreshToken, { expirationTtl: PENDING_SIGN_IN_SECONDS });
  return { pendingId, accessToken: tokens.access_token, accessTokenExpiresIn: tokens.expires_in };
}

async function connect(request, environment) {
  const { pendingId, spreadsheetId } = await request.json();
  if (!/^[a-z0-9]{12}$/.test(String(pendingId)) || !/^[A-Za-z0-9_-]{20,}$/.test(String(spreadsheetId))) throw new Error('Missing sign-in or sheet');
  const refreshToken = await environment.TEAMS.get(`pending:${pendingId}`);
  if (refreshToken === null) throw new Error('That sign-in expired. Sign in again');
  const accessToken = await accessTokenFromRefreshToken(await decryptToken(refreshToken, environment.TOKEN_ENCRYPTION_KEY), environment);
  await readTeamSheet(accessToken, spreadsheetId);
  const slug = newTeamSlug();
  await environment.TEAMS.put(`team:${slug}`, JSON.stringify({ spreadsheetId, refreshToken, connectedAt: new Date().toISOString() }));
  await environment.TEAMS.delete(`pending:${pendingId}`);
  return { slug };
}

async function verifiedCaptain(request, environment) {
  const { pendingId, slug } = await request.json();
  if (!/^[a-z0-9]{12}$/.test(String(pendingId)) || !/^[a-z0-9]{12}$/.test(String(slug))) throw new Error('Missing sign-in or team');
  const stored = await environment.TEAMS.get(`team:${slug}`, 'json');
  if (stored === null) throw new Error('This team link is not recognized');
  const refreshToken = await environment.TEAMS.get(`pending:${pendingId}`);
  if (refreshToken === null) throw new Error('That sign-in expired. Sign in again');
  const accessToken = await accessTokenFromRefreshToken(await decryptToken(refreshToken, environment.TOKEN_ENCRYPTION_KEY), environment);
  const sheet = await readTeamSheet(accessToken, stored.spreadsheetId).catch((error) => (error instanceof SheetGoneError ? null : Promise.reject(error)));
  return { pendingId, slug, stored, refreshToken, config: sheet?.config ?? null };
}

async function reconnect(request, environment) {
  const { pendingId, slug, stored, refreshToken, config } = await verifiedCaptain(request, environment);
  if (config === null) return { needsPick: true };
  await environment.TEAMS.put(`team:${slug}`, JSON.stringify({ ...stored, refreshToken, connectedAt: new Date().toISOString() }));
  await environment.TEAMS.delete(`pending:${pendingId}`);
  return { slug, spreadsheetId: stored.spreadsheetId, teamName: config.teamName, seasonLabel: config.seasonLabel };
}

async function disconnect(request, environment) {
  const { pendingId, slug, config } = await verifiedCaptain(request, environment);
  await environment.TEAMS.delete(`team:${slug}`);
  await environment.TEAMS.delete(`pending:${pendingId}`);
  await Promise.all(['team', 'stale', 'captain', 'cooldown'].map((kind) => caches.default.delete(cacheKey(kind, slug))));
  return { sheetGone: config === null };
}

async function captainAccess(request, slug, environment) {
  const { accessToken } = await request.json();
  return editorAccess(accessToken, slug, environment);
}

async function freshTeamPayload(request, slug, environment, context) {
  const { accessToken, fromCache } = await request.json();
  await recentEditorAccess(accessToken, slug, environment, context);
  return captainTeamPayload(slug, fromCache === true, environment, context);
}

const VIEW_ONLY_MESSAGE = 'You can view this sheet but not edit it. Ask the captain to share it with you as an editor';

async function editorAccess(accessToken, slug, environment) {
  if (typeof accessToken !== 'string' || accessToken === '') throw new Error('Missing sign-in');
  const stored = await environment.TEAMS.get(`team:${slug}`, 'json');
  if (stored === null) throw new Error(UNKNOWN_TEAM_MESSAGE);
  const response = await fetch(`${DRIVE_FILES_ADDRESS}/${stored.spreadsheetId}?fields=capabilities(canEdit)&supportsAllDrives=true`, { headers: { Authorization: `Bearer ${accessToken}` } });
  if (response.status === 401) throw new SignInRejectedError('Google did not accept your sign-in. Sign in again');
  if (response.status === 404) return sharedEditorAccess(accessToken, slug, environment);
  if (!response.ok) throw new Error(`Google could not check your access to the sheet (${response.status})`);
  const { capabilities } = await response.json();
  if (capabilities.canEdit !== true) throw new Error(VIEW_ONLY_MESSAGE);
  return { spreadsheetId: stored.spreadsheetId, throughWorker: false };
}

async function sharedEditorAccess(accessToken, slug, environment) {
  const { permissionId } = await signedInUser(accessToken, 'permissionId');
  const team = await loadTeam(slug, environment);
  const response = await fetch(`${DRIVE_FILES_ADDRESS}/${team.spreadsheetId}/permissions/${encodeURIComponent(permissionId)}?fields=role&supportsAllDrives=true`, { headers: { Authorization: `Bearer ${team.accessToken}` } });
  if (response.status === 404) throw new Error('This account is not on the team sheet. Ask your captain for an invite link');
  if (!response.ok) throw new Error(`Google could not check your access to the sheet (${response.status})`);
  const { role } = await response.json();
  if (!EDITOR_ROLES.includes(role)) throw new Error(VIEW_ONLY_MESSAGE);
  return { spreadsheetId: team.spreadsheetId, throughWorker: true };
}

async function editorCheckKey(accessToken, slug) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(accessToken));
  return new Request(`https://cache.invalid/editor/${slug}/${[...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')}`);
}

async function recentEditorAccess(accessToken, slug, environment, context) {
  const key = await editorCheckKey(accessToken, slug);
  const recent = await cachedJson(key);
  if (recent !== undefined) return recent;
  const access = await editorAccess(accessToken, slug, environment);
  cacheJson(context, key, access, EDITOR_CHECK_SECONDS);
  return access;
}

function sheetsAddress(spreadsheetId, path) {
  if (typeof path !== 'string' || !/^[?/:]/.test(path)) throw new Error('That is not a request for the team sheet');
  const base = `${SHEETS_ADDRESS}/${spreadsheetId}`;
  const address = new URL(base + path);
  const basePath = new URL(base).pathname;
  const insideSheet = address.origin === new URL(SHEETS_ADDRESS).origin && (address.pathname === basePath || address.pathname.startsWith(`${basePath}/`) || address.pathname.startsWith(`${basePath}:`));
  if (!insideSheet) throw new Error('That is not a request for the team sheet');
  return address;
}

async function sheetsThroughWorker(request, slug, environment, context) {
  const { accessToken, path, method = 'GET', body } = await request.json();
  if (method !== 'GET' && method !== 'POST') throw new Error('That is not a request for the team sheet');
  if (body !== undefined && typeof body !== 'string') throw new Error('That is not a request for the team sheet');
  try {
    await recentEditorAccess(accessToken, slug, environment, context);
  } catch (error) {
    if (error instanceof SignInRejectedError) return { status: 401 };
    throw error;
  }
  const team = await loadTeam(slug, environment);
  const response = await fetch(sheetsAddress(team.spreadsheetId, path), {
    method,
    headers: { Authorization: `Bearer ${team.accessToken}`, 'Content-Type': 'application/json' },
    ...(body !== undefined && { body }),
  });
  return { status: response.status, ...(response.ok && { body: await response.json() }) };
}

async function inviteKey(code) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(code));
  return `invite:${[...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')}`;
}

async function createInvite(request, slug, environment) {
  const { accessToken, code } = await request.json();
  if (!INVITE_CODE.test(String(code))) throw new Error('Missing invite code');
  await editorAccess(accessToken, slug, environment);
  await environment.TEAMS.put(await inviteKey(code), slug, { expirationTtl: INVITE_SECONDS });
  return {};
}

async function signedInUser(accessToken, field) {
  const response = await fetch(`${DRIVE_ABOUT_ADDRESS}?fields=user(${field})`, { headers: { Authorization: `Bearer ${accessToken}` } });
  if (response.status === 401) throw new SignInRejectedError('Google did not accept your sign-in. Sign in again');
  if (!response.ok) throw new Error(`Google could not say which account you signed in with (${response.status})`);
  return (await response.json()).user;
}

async function joinTeam(request, slug, environment) {
  const { accessToken, code } = await request.json();
  if (typeof accessToken !== 'string' || accessToken === '') throw new Error('Missing sign-in');
  if (!INVITE_CODE.test(String(code))) throw new Error(INVITE_GONE_MESSAGE);
  const key = await inviteKey(code);
  if ((await environment.TEAMS.get(key)) !== slug) throw new Error(INVITE_GONE_MESSAGE);
  const { emailAddress } = await signedInUser(accessToken, 'emailAddress');
  await shareSheetAsEditor(await loadTeam(slug, environment), emailAddress);
  await environment.TEAMS.delete(key);
  return {};
}

function sheetPermissionsAddress(spreadsheetId, rest = '') {
  return `${DRIVE_FILES_ADDRESS}/${spreadsheetId}/permissions${rest}`;
}

async function teamForEditor(request, slug, environment, context) {
  const fields = await request.json();
  await recentEditorAccess(fields.accessToken, slug, environment, context);
  return { fields, team: await loadTeam(slug, environment) };
}

async function listCaptains(request, slug, environment, context) {
  const { team } = await teamForEditor(request, slug, environment, context);
  const response = await fetch(`${sheetPermissionsAddress(team.spreadsheetId)}?fields=permissions(id,type,role,displayName,emailAddress)&supportsAllDrives=true`, { headers: { Authorization: `Bearer ${team.accessToken}` } });
  if (!response.ok) throw new Error(`Google could not list who can edit the sheet (${response.status})`);
  const { permissions = [] } = await response.json();
  const captains = permissions
    .filter((permission) => permission.type === 'user' && EDITOR_ROLES.includes(permission.role))
    .map((permission) => ({ permissionId: permission.id, name: permission.displayName ?? '', emailAddress: permission.emailAddress ?? '', isOwner: permission.role === 'owner' }))
    .sort((first, second) => Number(second.isOwner) - Number(first.isOwner) || first.name.localeCompare(second.name));
  return { captains };
}

async function removeCaptain(request, slug, environment, context) {
  const { fields, team } = await teamForEditor(request, slug, environment, context);
  if (typeof fields.permissionId !== 'string' || !/^[A-Za-z0-9_-]+$/.test(fields.permissionId)) throw new Error('Missing co-captain');
  const address = sheetPermissionsAddress(team.spreadsheetId, `/${fields.permissionId}`);
  const headers = { Authorization: `Bearer ${team.accessToken}` };
  const lookup = await fetch(`${address}?fields=role&supportsAllDrives=true`, { headers });
  if (lookup.status === 404) return {};
  if (!lookup.ok) throw new Error(`Google could not find that co-captain on the sheet (${lookup.status})`);
  if ((await lookup.json()).role === 'owner') throw new Error('The captain who owns the sheet can\'t be removed');
  const response = await fetch(`${address}?supportsAllDrives=true`, { method: 'DELETE', headers });
  if (!response.ok) throw new Error(`Google could not remove them from the sheet (${response.status})`);
  return {};
}

async function shareSheetAsEditor(team, emailAddress) {
  const response = await fetch(`${sheetPermissionsAddress(team.spreadsheetId)}?sendNotificationEmail=false&supportsAllDrives=true`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${team.accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'user', role: 'writer', emailAddress }),
  });
  if (!response.ok) throw new Error(`Google could not share the team sheet (${response.status})`);
}

async function addCaptain(request, slug, environment, context) {
  const { fields, team } = await teamForEditor(request, slug, environment, context);
  if (typeof fields.emailAddress !== 'string' || !/^[^\s@]+@[^\s@]+$/.test(fields.emailAddress)) throw new Error('Missing email address');
  await shareSheetAsEditor(team, fields.emailAddress);
  return {};
}

async function handleTeam(request, slug, isComment, environment, context) {
  if (!isComment) {
    if (request.method !== 'GET') throw new Error('This address only answers reads. Suggestions go to its /comment address');
    const payload = await publicTeamPayload(slug, environment, context);
    const requestedTab = new URL(request.url).searchParams.get('tab');
    if (requestedTab === null) return payload;
    const lineup = payload.lineups.find((candidate) => candidate.tabName === requestedTab);
    if (lineup === undefined) throw new Error(`Tab "${requestedTab}" is no longer a current lineup tab`);
    return { lineup, readAt: payload.readAt };
  }
  const { action, tab, text } = await request.json();
  if (action !== 'comment') throw new Error(`Unknown action "${action}"`);
  const payload = await publicTeamPayload(slug, environment, context);
  if (!payload.config.suggestionBox) throw new Error('The suggestion box is turned off');
  const trimmedComment = validatedComment(tab, text, payload.lineups.map((lineup) => lineup.tabName));
  if (!(await allowThisHour('comments', slug, COMMENTS_PER_HOUR))) throw new Error('Too many suggestions this hour, try again later');
  const { spreadsheetId, accessToken } = await loadTeam(slug, environment);
  await appendComment(accessToken, spreadsheetId, tab, trimmedComment);
  return {};
}

export default {
  async fetch(request, environment, context) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(request, environment) });
    }
    const { pathname } = new URL(request.url);
    if (pathname === '/robots.txt') return new Response('User-agent: *\nDisallow: /\n', { headers: { 'Content-Type': 'text/plain' } });
    try {
      if (request.method === 'POST' && pathname === '/api/signin') return jsonResponse({ ok: true, ...(await signIn(request, environment)) }, 200, request, environment);
      if (request.method === 'POST' && pathname === '/api/connect') return jsonResponse({ ok: true, ...(await connect(request, environment)) }, 200, request, environment);
      if (request.method === 'POST' && pathname === '/api/reconnect') return jsonResponse({ ok: true, ...(await reconnect(request, environment)) }, 200, request, environment);
      if (request.method === 'POST' && pathname === '/api/disconnect') return jsonResponse({ ok: true, ...(await disconnect(request, environment)) }, 200, request, environment);
      const captainMatch = CAPTAIN_ROUTE.exec(pathname);
      if (request.method === 'POST' && captainMatch !== null) return jsonResponse({ ok: true, ...(await captainAccess(request, captainMatch[1], environment)) }, 200, request, environment);
      const freshMatch = FRESH_ROUTE.exec(pathname);
      if (request.method === 'POST' && freshMatch !== null) return jsonResponse({ ok: true, ...(await freshTeamPayload(request, freshMatch[1], environment, context)) }, 200, request, environment);
      const inviteMatch = INVITE_ROUTE.exec(pathname);
      if (request.method === 'POST' && inviteMatch !== null) {
        const handler = inviteMatch[2] === 'invite' ? createInvite : joinTeam;
        return jsonResponse({ ok: true, ...(await handler(request, inviteMatch[1], environment)) }, 200, request, environment);
      }
      const sheetsMatch = SHEETS_ROUTE.exec(pathname);
      if (request.method === 'POST' && sheetsMatch !== null) return jsonResponse({ ok: true, ...(await sheetsThroughWorker(request, sheetsMatch[1], environment, context)) }, 200, request, environment);
      const captainsMatch = CAPTAINS_ROUTE.exec(pathname);
      if (request.method === 'POST' && captainsMatch !== null) {
        const handler = { remove: removeCaptain, add: addCaptain }[captainsMatch[2]] ?? listCaptains;
        return jsonResponse({ ok: true, ...(await handler(request, captainsMatch[1], environment, context)) }, 200, request, environment);
      }
      const teamMatch = TEAM_ROUTE.exec(pathname);
      if (teamMatch !== null) {
        const body = await handleTeam(request, teamMatch[1], teamMatch[2] !== undefined, environment, context);
        return jsonResponse({ ok: true, ...body }, 200, request, environment);
      }
      return jsonResponse({ ok: false, error: 'Not found' }, 404, request, environment);
    } catch (error) {
      console.error(pathname, error.constructor.name);
      return jsonResponse({ ok: false, error: error.message, ...(error instanceof ConnectionExpiredError && { reconnect: true }), ...(error instanceof SheetGoneError && { gone: true }), ...(error instanceof UnknownTeamError && { unknown: true }) }, 200, request, environment);
    }
  },
};
