import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { SLUG, environmentWithTeam, sheetWithLineups, withGoogle } from './support.js';

const context = () => ({ pending: [], waitUntil(promise) { this.pending.push(promise); } });

async function answer(request, environment) {
  const requestContext = context();
  const body = await (await worker.fetch(request, environment, requestContext)).json();
  await Promise.all(requestContext.pending);
  return body;
}

function sheetWithPlayer(name, rsvp) {
  const sheet = sheetWithLineups(['Game 1 Lineup', 'Game 2 Lineup']);
  sheet.sheets.forEach((tab, index) => {
    tab.data[0].rowData[0].values[1].formattedValue = String(index + 1);
    tab.data[0].rowData[2].values[0].formattedValue = name;
  });
  sheet.sheets[1].data[0].rowData[2].values[1].formattedValue = rsvp;
  return sheet;
}

function googleAnswering(sheet) {
  return (call) => {
    if (call.address.includes('oauth2')) return Response.json({ access_token: 'access' });
    if (call.address.includes('drive/v3/files')) return Response.json({ trashed: false, capabilities: { canEdit: true } });
    return Response.json(sheet);
  };
}

const cachedText = async (kind) => (await caches.default.match(new Request(`https://cache.invalid/${kind}/${SLUG}`)))?.text();
const freshRead = () => new Request(`https://worker.test/api/team/${SLUG}/fresh`, { method: 'POST', body: JSON.stringify({ accessToken: 'captain-token' }) });

test('the copies kept for players hold only short names', async () => {
  const environment = await environmentWithTeam();
  await withGoogle(googleAnswering(sheetWithPlayer('Chad Smithson', 'Yes')), async () => {
    await answer(new Request(`https://worker.test/api/team/${SLUG}`), environment);
    for (const kind of ['team', 'stale']) {
      const text = await cachedText(kind);
      assert.ok(text.includes('Chad S.'));
      assert.equal(text.includes('Smithson'), false);
    }
  });
});

test('a captain reading from the cache still gets full names', async () => {
  const environment = await environmentWithTeam();
  await withGoogle(googleAnswering(sheetWithPlayer('Chad Smithson', 'Yes')), async (calls) => {
    await answer(new Request(`https://worker.test/api/team/${SLUG}`), environment);
    const sheetReadsBefore = calls.filter((call) => call.address.includes('sheets.googleapis.com')).length;
    const captain = await answer(new Request(`https://worker.test/api/team/${SLUG}/fresh`, { method: 'POST', body: JSON.stringify({ accessToken: 'captain-token', fromCache: true }) }), environment);
    assert.equal(captain.lineups[0].players[0].name, 'Chad Smithson');
    assert.equal(calls.filter((call) => call.address.includes('sheets.googleapis.com')).length, sheetReadsBefore);
  });
});

test('a game with a bad RSVP is hidden without naming the player, and the other games still show', async () => {
  const environment = await environmentWithTeam();
  await withGoogle(googleAnswering(sheetWithPlayer('Chad Smithson', 'Probably')), async () => {
    for (const body of [await answer(new Request(`https://worker.test/api/team/${SLUG}`), environment), await answer(freshRead(), environment)]) {
      assert.equal(body.ok, true);
      assert.deepEqual(body.lineups.map((lineup) => lineup.tabName), ['Game 1 Lineup']);
      assert.equal(body.problems.length, 1);
      assert.match(body.problems[0], /Game 2 Lineup.*row 3.*hidden/);
      assert.equal(JSON.stringify(body.problems).includes('Chad'), false);
    }
  });
});

test('errors are logged by kind only, never with sheet text', async () => {
  const environment = await environmentWithTeam();
  const logged = [];
  const originalError = console.error;
  console.error = (...parts) => logged.push(parts.map(String).join(' '));
  try {
    await withGoogle(() => new Response('{}', { status: 500 }), async () => {
      await answer(new Request(`https://worker.test/api/team/${SLUG}`), environment);
    });
  } finally {
    console.error = originalError;
  }
  assert.deepEqual(logged, [`/api/team/${SLUG} Error`]);
});
