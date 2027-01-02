import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { SLUG, SPREADSHEET_ID, environmentWithTeam, noContext, withGoogle } from './support.js';

const post = (path, body) => new Request(`https://worker.test/api/team/${SLUG}/${path}`, { method: 'POST', body: JSON.stringify(body) });
const SHARING = [
  { id: 'kat', type: 'user', role: 'writer', displayName: 'Kat Morales', emailAddress: 'kat@example.com' },
  { id: 'viewer', type: 'user', role: 'reader', displayName: 'Vic Viewer', emailAddress: 'vic@example.com' },
  { id: 'anyoneWithLink', type: 'anyone', role: 'writer' },
  { id: 'duncan', type: 'user', role: 'owner', displayName: 'Duncan Wood', emailAddress: 'duncan@example.com' },
  { id: 'ana', type: 'user', role: 'writer', displayName: 'Ana Diaz', emailAddress: 'ana@example.com' },
];

function google({ askerCanEdit = true } = {}) {
  return (call) => {
    if (call.address.includes('oauth2')) return Response.json({ access_token: 'team-token' });
    if (call.authorization === 'Bearer kat-token' && call.address.includes(`/files/${SPREADSHEET_ID}?`)) return askerCanEdit ? Response.json({ capabilities: { canEdit: true } }) : Response.json({ capabilities: { canEdit: false } });
    if (call.method === 'DELETE') return new Response(null, { status: 204 });
    if (call.method === 'POST' && call.address.includes('/permissions?')) return Response.json({ id: 'new' });
    const single = /\/permissions\/([^?]+)\?/.exec(call.address);
    if (single !== null) {
      const permission = SHARING.find((candidate) => candidate.id === single[1]);
      return permission === undefined ? new Response('{}', { status: 404 }) : Response.json({ role: permission.role });
    }
    if (call.address.includes('/permissions?')) return Response.json({ permissions: SHARING });
    return new Response('{}', { status: 404 });
  };
}

async function send(path, body, answer = google()) {
  const environment = await environmentWithTeam();
  return withGoogle(answer, async (calls) => ({ body: await (await worker.fetch(post(path, body), environment, noContext)).json(), calls }));
}

test('the captains list is the people who can edit the sheet, owner first, then by name', async () => {
  const { body, calls } = await send('captains', { accessToken: 'kat-token' });
  assert.equal(body.ok, true);
  assert.deepEqual(body.captains, [
    { permissionId: 'duncan', name: 'Duncan Wood', emailAddress: 'duncan@example.com', isOwner: true },
    { permissionId: 'ana', name: 'Ana Diaz', emailAddress: 'ana@example.com', isOwner: false },
    { permissionId: 'kat', name: 'Kat Morales', emailAddress: 'kat@example.com', isOwner: false },
  ]);
  assert.equal(calls.find((call) => call.address.includes('/permissions?')).authorization, 'Bearer team-token');
});

test('only an editor can see the captains list', async () => {
  const { body } = await send('captains', { accessToken: 'kat-token' }, google({ askerCanEdit: false }));
  assert.equal(body.ok, false);
  assert.equal(body.captains, undefined);
});

test('removing a co-captain takes them off the sheet with the team\'s connection', async () => {
  const { body, calls } = await send('captains/remove', { accessToken: 'kat-token', permissionId: 'ana' });
  assert.equal(body.ok, true);
  const removal = calls.find((call) => call.method === 'DELETE');
  assert.match(removal.address, new RegExp(`/files/${SPREADSHEET_ID}/permissions/ana\\?`));
  assert.equal(removal.authorization, 'Bearer team-token');
});

test('the owner can\'t be removed, and an odd id is refused before Google is asked to delete anything', async () => {
  const owner = await send('captains/remove', { accessToken: 'kat-token', permissionId: 'duncan' });
  assert.match(owner.body.error, /can't be removed/);
  assert.equal(owner.calls.some((call) => call.method === 'DELETE'), false);
  const odd = await send('captains/remove', { accessToken: 'kat-token', permissionId: '../duncan' });
  assert.equal(odd.body.ok, false);
  assert.equal(odd.calls.some((call) => call.method === 'DELETE'), false);
});

test('undoing a removal shares the sheet with them again, with no Google email', async () => {
  const { body, calls } = await send('captains/add', { accessToken: 'kat-token', emailAddress: 'ana@example.com' });
  assert.equal(body.ok, true);
  const share = calls.find((call) => call.method === 'POST' && call.address.includes('/permissions?'));
  assert.match(share.address, /sendNotificationEmail=false/);
  assert.deepEqual(JSON.parse(share.body), { type: 'user', role: 'writer', emailAddress: 'ana@example.com' });
  assert.equal((await send('captains/add', { accessToken: 'kat-token', emailAddress: 'not an email' })).body.ok, false);
});
