import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { ALLOWED_ORIGIN, SLUG, SPREADSHEET_ID, environmentWithTeam, noContext, withGoogle } from './support.js';

const CODE = 'abcdefghijklmnopqrst';
const post = (path, body) => new Request(`https://worker.test${path}`, { method: 'POST', headers: { Origin: ALLOWED_ORIGIN }, body: JSON.stringify(body) });
const answer = async (request, environment) => (await worker.fetch(request, environment, noContext)).json();
const inviteKeys = (environment) => [...environment.TEAMS.data.keys()].filter((key) => key.startsWith('invite:'));

function google({ canEdit = true, shareStatus = 200 } = {}) {
  return (call) => {
    if (call.address.includes('oauth2')) return Response.json({ access_token: 'team-token' });
    if (call.address.includes('/about')) return Response.json({ user: { emailAddress: 'jim@example.com' } });
    if (call.address.includes('/permissions')) return Response.json({}, { status: shareStatus });
    return Response.json({ capabilities: { canEdit } });
  };
}

async function environmentWithInvite() {
  const environment = await environmentWithTeam();
  await withGoogle(google(), () => answer(post(`/api/team/${SLUG}/invite`, { accessToken: 'captain-token', code: CODE }), environment));
  return environment;
}

test('an editor makes an invite that is stored only as a hash of its code and expires in a week', async () => {
  const environment = await environmentWithInvite();
  const [key] = inviteKeys(environment);
  assert.equal(key.includes(CODE), false);
  assert.equal(environment.TEAMS.data.get(key), SLUG);
  assert.equal(environment.TEAMS.putOptions.get(key).expirationTtl, 7 * 24 * 3600);
});

test('someone who cannot edit the sheet cannot make an invite', async () => {
  const environment = await environmentWithTeam();
  await withGoogle(google({ canEdit: false }), async () => {
    const body = await answer(post(`/api/team/${SLUG}/invite`, { accessToken: 'viewer-token', code: CODE }), environment);
    assert.equal(body.ok, false);
    assert.deepEqual(inviteKeys(environment), []);
  });
});

test('joining shares the sheet with the signed-in account, with no Google email, and the link then stops working', async () => {
  const environment = await environmentWithInvite();
  await withGoogle(google(), async (calls) => {
    const body = await answer(post(`/api/team/${SLUG}/join`, { accessToken: 'jim-token', code: CODE }), environment);
    assert.equal(body.ok, true);
    assert.equal(body.spreadsheetId, SPREADSHEET_ID);
    assert.equal(calls.find((call) => call.address.includes('/about')).authorization, 'Bearer jim-token');
    const share = calls.find((call) => call.address.includes('/permissions'));
    assert.match(share.address, new RegExp(`/files/${SPREADSHEET_ID}/permissions\\?sendNotificationEmail=false`));
    assert.equal(share.authorization, 'Bearer team-token');
    assert.deepEqual(JSON.parse(share.body), { type: 'user', role: 'writer', emailAddress: 'jim@example.com' });
    assert.deepEqual(inviteKeys(environment), []);
    const again = await answer(post(`/api/team/${SLUG}/join`, { accessToken: 'someone-token', code: CODE }), environment);
    assert.match(again.error, /already used or has expired/);
  });
});

test('an invite only works on its own team, and an unknown code is refused without calling Google', async () => {
  const environment = await environmentWithInvite();
  await withGoogle(google(), async (calls) => {
    assert.match((await answer(post('/api/team/zzzzzzzzzzzz/join', { accessToken: 'jim-token', code: CODE }), environment)).error, /already used or has expired/);
    assert.match((await answer(post(`/api/team/${SLUG}/join`, { accessToken: 'jim-token', code: 'zzzzzzzzzzzzzzzzzzzz' }), environment)).error, /already used or has expired/);
    assert.equal(calls.length, 0);
    assert.equal(inviteKeys(environment).length, 1);
  });
});

test('if Google refuses the share, the invite still works for another try', async () => {
  const environment = await environmentWithInvite();
  await withGoogle(google({ shareStatus: 403 }), async () => {
    const body = await answer(post(`/api/team/${SLUG}/join`, { accessToken: 'jim-token', code: CODE }), environment);
    assert.match(body.error, /could not add you/);
    assert.equal(inviteKeys(environment).length, 1);
  });
});
