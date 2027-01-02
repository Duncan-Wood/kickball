import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { SLUG, SPREADSHEET_ID, environmentWithTeam, noContext, withGoogle } from './support.js';

const sheetsRequest = (body) => new Request(`https://worker.test/api/team/${SLUG}/sheets`, { method: 'POST', body: JSON.stringify(body) });
const sheetsCalls = (calls) => calls.filter((call) => call.address.startsWith('https://sheets.googleapis.com'));

function google({ sharedRole = 'writer', signInAccepted = true } = {}) {
  return (call) => {
    if (call.address.includes('oauth2')) return Response.json({ access_token: 'team-token' });
    if (call.address.startsWith('https://sheets.googleapis.com')) return Response.json({ replies: ['saved'] });
    if (!signInAccepted && call.authorization === 'Bearer jim-token') return new Response('{}', { status: 401 });
    if (call.address.includes('/about')) return Response.json({ user: { permissionId: 'jim-permission' } });
    if (call.address.includes('/permissions/')) return sharedRole === null ? new Response('{}', { status: 404 }) : Response.json({ role: sharedRole });
    return new Response('{}', { status: 404 });
  };
}

async function send(body, answer = google(), environment = undefined) {
  const team = environment ?? await environmentWithTeam();
  return withGoogle(answer, async (calls) => ({ body: await (await worker.fetch(sheetsRequest(body), team, noContext)).json(), calls }));
}

test('a co-captain\'s save goes to the team sheet with the team\'s sign-in and returns Google\'s answer', async () => {
  const saveBody = JSON.stringify({ requests: [{ updateCells: {} }] });
  const { body, calls } = await send({ accessToken: 'jim-token', path: ':batchUpdate', method: 'POST', body: saveBody });
  assert.equal(body.ok, true);
  assert.equal(body.status, 200);
  assert.deepEqual(body.body, { replies: ['saved'] });
  const [save] = sheetsCalls(calls);
  assert.equal(save.address, `https://sheets.googleapis.com/v4/spreadsheets/${SPREADSHEET_ID}:batchUpdate`);
  assert.equal(save.method, 'POST');
  assert.equal(save.authorization, 'Bearer team-token');
  assert.equal(save.body, saveBody);
});

test('reads of the sheet\'s tabs and ranges pass through with their query', async () => {
  const { calls } = await send({ accessToken: 'jim-token', path: `/values/${encodeURIComponent("'Game 1'!A1:B2")}?valueRenderOption=FORMULA` });
  assert.equal(sheetsCalls(calls)[0].address, `https://sheets.googleapis.com/v4/spreadsheets/${SPREADSHEET_ID}/values/'Game%201'!A1%3AB2?valueRenderOption=FORMULA`);
});

test('a request that would reach any other sheet or site is refused before Google is asked', async () => {
  for (const path of ['/../other-sheet', '/%2e%2e/other-sheet', '/values/../../other-sheet:batchUpdate', 'https://evil.example/', '', 42]) {
    const { body, calls } = await send({ accessToken: 'jim-token', path });
    assert.equal(body.ok, false, String(path));
    assert.deepEqual(sheetsCalls(calls), []);
  }
  const { body } = await send({ accessToken: 'jim-token', path: ':batchUpdate', method: 'DELETE' });
  assert.equal(body.ok, false);
});

test('someone who is not an editor on the sheet cannot use it', async () => {
  for (const sharedRole of [null, 'reader']) {
    const { body, calls } = await send({ accessToken: 'jim-token', path: '/values:batchUpdate', method: 'POST', body: '{}' }, google({ sharedRole }));
    assert.equal(body.ok, false);
    assert.deepEqual(sheetsCalls(calls), []);
  }
});

test('an expired sign-in comes back as a 401 so the page signs in again', async () => {
  const { body, calls } = await send({ accessToken: 'jim-token', path: '/values/A1' }, google({ signInAccepted: false }));
  assert.equal(body.ok, true);
  assert.equal(body.status, 401);
  assert.deepEqual(sheetsCalls(calls), []);
});

test('the editor check is reused for a few minutes, so each save does not ask Google who you are again', async () => {
  const environment = await environmentWithTeam();
  await withGoogle(google(), async (calls) => {
    await worker.fetch(sheetsRequest({ accessToken: 'jim-token', path: '/values/A1' }), environment, noContext);
    await worker.fetch(sheetsRequest({ accessToken: 'jim-token', path: '/values/B1' }), environment, noContext);
    assert.equal(calls.filter((call) => call.address.includes('/about')).length, 1);
    assert.equal(sheetsCalls(calls).length, 2);
  });
});
