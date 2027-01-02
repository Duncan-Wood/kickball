import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { SLUG, SPREADSHEET_ID, environmentWithTeam, noContext, withGoogle } from './support.js';

const captainRequest = (slug, accessToken) => new Request(`https://worker.test/api/team/${slug}/captain`, { method: 'POST', body: JSON.stringify({ accessToken }) });

function google({ ownCanEdit = null, sharedRole = null } = {}) {
  return (call) => {
    if (call.address.includes('oauth2')) return Response.json({ access_token: 'team-token' });
    if (call.address.includes('/about')) return Response.json({ user: { permissionId: 'jim-permission' } });
    if (call.address.includes('/permissions/')) return sharedRole === null ? new Response('{}', { status: 404 }) : Response.json({ role: sharedRole });
    return ownCanEdit === null ? new Response('{}', { status: 404 }) : Response.json({ capabilities: { canEdit: ownCanEdit } });
  };
}

async function askAs(accessToken, answer, slug = SLUG) {
  const environment = await environmentWithTeam();
  return withGoogle(answer, async (calls) => ({ body: await (await worker.fetch(captainRequest(slug, accessToken), environment, noContext)).json(), calls }));
}

test('the captain, whose own sign-in can edit the sheet, edits it directly', async () => {
  const { body, calls } = await askAs('captain-token', google({ ownCanEdit: true }));
  assert.equal(body.ok, true);
  assert.equal(body.spreadsheetId, SPREADSHEET_ID);
  assert.equal(body.throughWorker, false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].authorization, 'Bearer captain-token');
  assert.match(calls[0].address, new RegExp(`/files/${SPREADSHEET_ID}\\?`));
});

test('a co-captain the sheet is shared with as an editor edits through the service, with no file picker', async () => {
  const { body, calls } = await askAs('jim-token', google({ sharedRole: 'writer' }));
  assert.equal(body.ok, true);
  assert.equal(body.spreadsheetId, SPREADSHEET_ID);
  assert.equal(body.throughWorker, true);
  assert.equal(calls.find((call) => call.address.includes('/about')).authorization, 'Bearer jim-token');
  const sharingCheck = calls.find((call) => call.address.includes('/permissions/'));
  assert.match(sharingCheck.address, new RegExp(`/files/${SPREADSHEET_ID}/permissions/jim-permission\\?`));
  assert.equal(sharingCheck.authorization, 'Bearer team-token');
});

test('someone the sheet is not shared with is refused without learning which sheet it is', async () => {
  const { body } = await askAs('stranger-token', google());
  assert.equal(body.ok, false);
  assert.match(body.error, /not on the team sheet/);
  assert.equal(body.spreadsheetId, undefined);
});

test('someone the sheet is shared with only to view or comment is refused', async () => {
  for (const sharedRole of ['reader', 'commenter']) {
    const { body } = await askAs('viewer-token', google({ sharedRole }));
    assert.equal(body.ok, false);
    assert.match(body.error, /not edit/);
  }
  const { body } = await askAs('viewer-token', google({ ownCanEdit: false }));
  assert.match(body.error, /not edit/);
  assert.equal(body.spreadsheetId, undefined);
});

test('a missing token is refused before Google is asked', async () => {
  const { body, calls } = await askAs('', google({ ownCanEdit: true }));
  assert.equal(body.ok, false);
  assert.equal(calls.length, 0);
});

test('an unknown team is refused', async () => {
  const { body } = await askAs('token', google({ ownCanEdit: true }), 'zzzzzzzzzzzz');
  assert.equal(body.ok, false);
  assert.match(body.error, /not recognized/);
});
