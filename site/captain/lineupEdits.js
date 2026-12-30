import { applyAddedPlayers, applyFieldingChanges, applyKickingMove, applyRemovedPlayers, applyRestoredPlayers, applyRsvp, cellAddress, gridGrowthRequests, inverseKickingMove, lastGridRow, lineupPlayer, playersToAdd, rowAfterMove } from '../edits.js';
import { columnValues, confirmSheetStillMatches, sheetIdFor, sheetsRequest, writeValues } from './sheetApi.js';
import { RSVP_ANSWERS } from './state.js';

const RSVP_COLUMN_INDEX = 1;

function currentVersionOf(lineup) {
  return window.fieldView.allLineups().find((candidate) => candidate.tabName === lineup.tabName) ?? lineup;
}

function nameExpectations(lineup, sheetRows) {
  return [...new Set(sheetRows)].map((sheetRow) => ({ address: cellAddress(lineup.tabName, 0, sheetRow), expected: lineupPlayer(lineup, sheetRow).name }));
}

function rowExpectations(lineup, player) {
  return [
    { address: cellAddress(lineup.tabName, 0, player.sheetRow), expected: player.name },
    { address: cellAddress(lineup.tabName, RSVP_COLUMN_INDEX, player.sheetRow), expected: player.rsvp },
    ...lineup.inningColumns.map((columnIndex, inningIndex) => ({ address: cellAddress(lineup.tabName, columnIndex, player.sheetRow), expected: player.positions[inningIndex] })),
  ];
}

function rowWrites(lineup, { sheetRow, name, rsvp, positions }) {
  const rsvpText = RSVP_ANSWERS.find((answer) => answer.toLowerCase() === rsvp) ?? '';
  return [
    { range: cellAddress(lineup.tabName, 0, sheetRow), values: [[name]] },
    { range: cellAddress(lineup.tabName, RSVP_COLUMN_INDEX, sheetRow), values: [[rsvpText]] },
    ...lineup.inningColumns.map((columnIndex, inningIndex) => ({ range: cellAddress(lineup.tabName, columnIndex, sheetRow), values: [[positions[inningIndex]]] })),
  ];
}

export function prepareFielding(lineupWhenEditing, changes) {
  const lineup = currentVersionOf(lineupWhenEditing);
  const reversal = changes.map(({ sheetRow, inningIndex }) => ({ sheetRow, inningIndex, value: lineupPlayer(lineup, sheetRow).positions[inningIndex] }));
  const expectations = [
    ...nameExpectations(lineup, changes.map(({ sheetRow }) => sheetRow)),
    ...changes.map(({ sheetRow, inningIndex }) => ({ address: cellAddress(lineup.tabName, lineup.inningColumns[inningIndex], sheetRow), expected: lineupPlayer(lineup, sheetRow).positions[inningIndex] })),
  ];
  const writes = changes.map(({ sheetRow, inningIndex, value }) => ({ range: cellAddress(lineup.tabName, lineup.inningColumns[inningIndex], sheetRow), values: [[value]] }));
  lineup.players = applyFieldingChanges(lineup.players, changes);
  return {
    commit: async () => {
      await confirmSheetStillMatches(expectations);
      await writeValues(writes);
    },
    reverse: () => prepareFielding(lineup, reversal),
  };
}

export async function saveLineupRows(lineupWhenEditing, players) {
  const lineup = currentVersionOf(lineupWhenEditing);
  const previousPlayers = lineup.players;
  await confirmSheetStillMatches(previousPlayers.flatMap((player) => rowExpectations(lineup, player)));
  await writeValues(players.flatMap((player) => rowWrites(lineup, player)), 'RAW');
  lineup.players = [...players].sort((first, second) => first.sheetRow - second.sheetRow);
  return () => saveLineupRows(lineup, previousPlayers);
}

export async function saveKickingMove(lineupWhenEditing, move, sourceRow, targetRow) {
  const lineup = currentVersionOf(lineupWhenEditing);
  await confirmSheetStillMatches(nameExpectations(lineup, [sourceRow, targetRow]));
  const sheetId = await sheetIdFor(lineup.tabName);
  await sheetsRequest(':batchUpdate', {
    method: 'POST',
    body: JSON.stringify({
      requests: [{ moveDimension: { source: { sheetId, dimension: 'ROWS', startIndex: move.fromRow - 1, endIndex: move.fromRow }, destinationIndex: move.destinationIndex } }],
    }),
  });
  lineup.players = applyKickingMove(lineup.players, move);
  lineup.spareRows = lineup.spareRows.map((sheetRow) => rowAfterMove(sheetRow, move)).sort((first, second) => first - second);
  return () => saveKickingMove(lineup, inverseKickingMove(move), move.finalRow, move.fromRow);
}

export function prepareRsvps(lineupWhenEditing, answers) {
  const lineup = currentVersionOf(lineupWhenEditing);
  const previousAnswers = answers.map(({ sheetRow }) => {
    const { rsvp } = lineupPlayer(lineup, sheetRow);
    return { sheetRow, answer: RSVP_ANSWERS.find((candidate) => candidate.toLowerCase() === rsvp) ?? '' };
  });
  const address = (sheetRow) => cellAddress(lineup.tabName, RSVP_COLUMN_INDEX, sheetRow);
  const expectations = [
    ...nameExpectations(lineup, answers.map(({ sheetRow }) => sheetRow)),
    ...answers.map(({ sheetRow }) => ({ address: address(sheetRow), expected: lineupPlayer(lineup, sheetRow).rsvp })),
  ];
  const writes = answers.map(({ sheetRow, answer }) => ({ range: address(sheetRow), values: [[answer]] }));
  const answerByRow = new Map(answers.map(({ sheetRow, answer }) => [sheetRow, answer.toLowerCase()]));
  lineup.players = lineup.players.map((candidate) => (answerByRow.has(candidate.sheetRow) ? applyRsvp(candidate, answerByRow.get(candidate.sheetRow)) : candidate));
  return {
    commit: async () => {
      await confirmSheetStillMatches(expectations);
      await writeValues(writes);
    },
    reverse: () => prepareRsvps(lineup, previousAnswers),
  };
}

export async function saveRemovedPlayers(lineupWhenEditing, sheetRows) {
  const lineup = currentVersionOf(lineupWhenEditing);
  const removed = sheetRows.map((sheetRow) => lineupPlayer(lineup, sheetRow));
  await confirmSheetStillMatches(removed.flatMap((player) => rowExpectations(lineup, player)));
  const blankRow = (player) => rowWrites(lineup, { ...player, name: '', rsvp: '', positions: player.positions.map(() => '') });
  await writeValues(removed.flatMap(blankRow), 'RAW');
  Object.assign(lineup, applyRemovedPlayers(lineup, sheetRows));
  return () => saveRestoredPlayers(lineup, removed);
}

async function saveRestoredPlayers(lineupWhenEditing, restoredPlayers) {
  const lineup = currentVersionOf(lineupWhenEditing);
  await confirmSheetStillMatches(restoredPlayers.map(({ sheetRow }) => ({ address: cellAddress(lineup.tabName, 0, sheetRow), expected: '' })));
  await writeValues(restoredPlayers.flatMap((player) => rowWrites(lineup, player)), 'RAW');
  Object.assign(lineup, applyRestoredPlayers(lineup, restoredPlayers));
  return () => saveRemovedPlayers(lineup, restoredPlayers.map(({ sheetRow }) => sheetRow));
}

export async function growGrid(tabName, extraRows) {
  const quotedTab = `'${tabName.replaceAll("'", "''")}'`;
  const lastRow = lastGridRow(await columnValues(`${quotedTab}!A:A`));
  if (lastRow === null) throw new Error(`The "${tabName}" tab has lost its Name or Open spots row, so no players can be added to it`);
  const { values = [[]] } = await sheetsRequest(`/values/${encodeURIComponent(`${quotedTab}!${lastRow}:${lastRow}`)}?valueRenderOption=FORMULA`);
  const formulaColumns = values[0].flatMap((cell, columnIndex) => (String(cell).startsWith('=') ? [columnIndex] : []));
  const sheetId = await sheetIdFor(tabName);
  await sheetsRequest(':batchUpdate', { method: 'POST', body: JSON.stringify({ requests: gridGrowthRequests(sheetId, lastRow, formulaColumns, extraRows) }) });
  return Array.from({ length: extraRows }, (unused, index) => lastRow + 1 + index);
}

export async function saveAddedPlayers(lineupWhenEditing, names, answer = 'Yes') {
  const lineup = currentVersionOf(lineupWhenEditing);
  const missingRows = names.length - lineup.spareRows.length;
  if (missingRows > 0) lineup.spareRows = [...lineup.spareRows, ...await growGrid(lineup.tabName, missingRows)];
  const additions = playersToAdd(lineup.spareRows, names, lineup.players);
  await confirmSheetStillMatches(additions.map(({ sheetRow }) => ({ address: cellAddress(lineup.tabName, 0, sheetRow), expected: '' })));
  await writeValues(additions.map(({ name, sheetRow }) => ({ range: `${cellAddress(lineup.tabName, 0, sheetRow)}:${cellAddress(lineup.tabName, RSVP_COLUMN_INDEX, sheetRow).split('!')[1]}`, values: [[name, answer]] })), 'RAW');
  Object.assign(lineup, applyAddedPlayers(lineup, additions, lineup.innings.length, answer.toLowerCase()));
  return () => saveRemovedPlayers(lineup, additions.map(({ sheetRow }) => sheetRow));
}

export function inOrder(actions) {
  return async () => {
    const reversals = [];
    for (const action of actions) reversals.push(await action());
    return inOrder(reversals.reverse());
  };
}
