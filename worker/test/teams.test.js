import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findTeams } from '../../site/teams.js';
import { withGoogle } from './support.js';

test('signing in finds a team from the Team link row on its Team Config tab', async () => {
  const answer = (call) => (call.address.includes('/drive/v3/files')
    ? Response.json({ files: [{ id: 'sheet-1' }, { id: 'other-sheet' }] })
    : Response.json({ values: call.address.includes('sheet-1')
      ? [['Setting', 'Value'], ['Team name', 'Sunday Sloths'], ['Season label', "Winter '27"], [], ['Team link', 'https://duncan-wood.github.io/kickball/?team=ypzahr3uw8jw']]
      : [['Budget', '12']] }));
  await withGoogle(answer, async () => {
    assert.deepEqual(await findTeams('token'), [{ slug: 'ypzahr3uw8jw', spreadsheetId: 'sheet-1', teamName: 'Sunday Sloths', seasonLabel: "Winter '27" }]);
  });
});
