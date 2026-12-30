import { isAttending } from './rsvp.js';
import { KICKING_STYLES, POSITION_CODES, SCHEDULE_ARCHIVED_COLUMN_INDEX } from './template.js';

export function columnLetter(columnIndex) {
  let letters = '';
  for (let remaining = columnIndex + 1; remaining > 0; remaining = Math.floor((remaining - 1) / 26)) {
    letters = String.fromCharCode(65 + ((remaining - 1) % 26)) + letters;
  }
  return letters;
}

export function cellAddress(tabName, columnIndex, sheetRow) {
  return `'${tabName.replaceAll("'", "''")}'!${columnLetter(columnIndex)}${sheetRow}`;
}

export function lineupPlayer(lineup, sheetRow) {
  return lineup.players.find((player) => player.sheetRow === sheetRow);
}

function playerAt(players, sheetRow) {
  const player = players.find((candidate) => candidate.sheetRow === sheetRow);
  if (player === undefined) throw new Error('That player is no longer in the lineup');
  return player;
}

export function fieldingChanges(players, inningIndex, sourceRow, target) {
  const source = playerAt(players, sourceRow);
  const sourcePosition = source.positions[inningIndex];
  if (target.kind === 'bench') return sourcePosition === '' ? [] : [{ sheetRow: source.sheetRow, value: '' }];
  if (target.kind === 'player') {
    const other = playerAt(players, target.sheetRow);
    if (other.sheetRow === source.sheetRow) return [];
    return [
      { sheetRow: source.sheetRow, value: other.positions[inningIndex] },
      { sheetRow: other.sheetRow, value: sourcePosition },
    ];
  }
  const occupants = players.filter((player) => player.attending && player.sheetRow !== source.sheetRow && player.positions[inningIndex] === target.position);
  if (occupants.length > 1) throw new Error(`${target.position} has ${occupants.map((player) => player.name).join(' and ')}. Move one of them first`);
  if (occupants.length === 0) return sourcePosition === target.position ? [] : [{ sheetRow: source.sheetRow, value: target.position }];
  return [
    { sheetRow: source.sheetRow, value: target.position },
    { sheetRow: occupants[0].sheetRow, value: sourcePosition },
  ];
}

export function copyInningChanges(players, sourceInningIndex, targetInningIndex) {
  return players
    .filter((player) => player.positions[targetInningIndex] !== player.positions[sourceInningIndex])
    .map((player) => ({ sheetRow: player.sheetRow, inningIndex: targetInningIndex, value: player.positions[sourceInningIndex] }));
}

export function applyFieldingChanges(players, changes) {
  return players.map((player) => {
    const playerChanges = changes.filter((candidate) => candidate.sheetRow === player.sheetRow);
    if (playerChanges.length === 0) return player;
    return { ...player, positions: player.positions.map((position, index) => playerChanges.find((change) => change.inningIndex === index)?.value ?? position) };
  });
}

export function kickingMove(players, sourceRow, targetRow) {
  const source = playerAt(players, sourceRow);
  const target = playerAt(players, targetRow);
  if (source.sheetRow === target.sheetRow) return null;
  return {
    fromRow: source.sheetRow,
    finalRow: target.sheetRow,
    destinationIndex: source.sheetRow < target.sheetRow ? target.sheetRow : target.sheetRow - 1,
  };
}

export function rowAfterMove(sheetRow, { fromRow, finalRow }) {
  if (sheetRow === fromRow) return finalRow;
  if (fromRow < finalRow && sheetRow > fromRow && sheetRow <= finalRow) return sheetRow - 1;
  if (finalRow < fromRow && sheetRow >= finalRow && sheetRow < fromRow) return sheetRow + 1;
  return sheetRow;
}

export function applyKickingMove(players, move) {
  return players
    .map((player) => ({ ...player, sheetRow: rowAfterMove(player.sheetRow, move) }))
    .sort((first, second) => first.sheetRow - second.sheetRow);
}

export function rosterNamesToAdd(rosterNames, players) {
  const inLineup = new Set(players.map((player) => player.name.toLowerCase()));
  return rosterNames.filter((name) => !inLineup.has(name.toLowerCase()));
}

export function playersToAdd(spareRows, names, players) {
  const lastPlayerRow = Math.max(0, ...players.map((player) => player.sheetRow));
  const rowsInFillOrder = [...spareRows.filter((sheetRow) => sheetRow > lastPlayerRow), ...spareRows.filter((sheetRow) => sheetRow < lastPlayerRow)];
  return names.map((name, index) => ({ name, sheetRow: rowsInFillOrder[index] }));
}

export function applyAddedPlayers(lineup, additions, inningCount, answer = 'yes') {
  const addedRows = new Set(additions.map(({ sheetRow }) => sheetRow));
  const added = additions.map(({ name, sheetRow }) => ({ name, sheetRow, attending: isAttending(answer), rsvp: answer, positions: Array.from({ length: inningCount }, () => '') }));
  return {
    players: [...lineup.players, ...added].sort((first, second) => first.sheetRow - second.sheetRow),
    spareRows: lineup.spareRows.filter((sheetRow) => !addedRows.has(sheetRow)),
  };
}

export function applyRsvp(player, answer) {
  return { ...player, rsvp: answer, attending: isAttending(answer) };
}

export function nextGameNumber(lineups) {
  return Math.max(0, ...lineups.map((lineup) => lineup.gameNumber ?? 0)) + 1;
}

export function scheduleIds(scheduleRows) {
  return scheduleRows.slice(1).map((cells) => (cells[0] ?? '').trim()).filter((id) => id !== '');
}

export function nextGameId(scheduledIds, lineups) {
  const scheduledNumbers = scheduledIds.filter((id) => /^\d+$/.test(id)).map(Number);
  return String(Math.max(nextGameNumber(lineups), ...scheduledNumbers.map((number) => number + 1)));
}

export function nextGameDefaults(games) {
  const dated = games
    .map((game) => ({ game, date: isoDateFromDisplayed(game.date) }))
    .filter(({ date }) => date !== '')
    .sort((first, second) => first.date.localeCompare(second.date));
  if (dated.length === 0) return { date: '', time: '', location: '' };
  const { game, date } = dated[dated.length - 1];
  return { date: seasonDates(date, 2)[1], time: isoTimeFromDisplayed(game.time), location: game.location };
}

export function copiedLineup(players, sourcePlayers, inningCount) {
  const nameKey = (name) => name.trim().toLowerCase();
  const sourceAttending = sourcePlayers.filter((player) => player.attending);
  const sourceOrder = new Map(sourceAttending.map((player, index) => [nameKey(player.name), index]));
  const sourceByName = new Map(sourceAttending.map((player) => [nameKey(player.name), player]));
  const attending = players.filter((player) => player.attending);
  const orderOf = (player) => sourceOrder.get(nameKey(player.name)) ?? sourceAttending.length;
  const reordered = [...attending].sort((first, second) => orderOf(first) - orderOf(second));
  const attendingRows = attending.map((player) => player.sheetRow).sort((first, second) => first - second);
  const copied = reordered.map((player, index) => {
    const source = sourceByName.get(nameKey(player.name));
    const positions = Array.from({ length: inningCount }, (unused, inningIndex) => (source === undefined ? player.positions[inningIndex] : source.positions[inningIndex] ?? ''));
    return { ...player, sheetRow: attendingRows[index], positions };
  });
  return [...copied, ...players.filter((player) => !player.attending)].sort((first, second) => first.sheetRow - second.sheetRow);
}

export function inverseKickingMove({ fromRow, finalRow }) {
  return { fromRow: finalRow, finalRow: fromRow, destinationIndex: finalRow < fromRow ? fromRow : fromRow - 1 };
}

export function occupantsOf(players, inningIndex, position) {
  return players.filter((player) => player.attending && player.positions[inningIndex] === position);
}

function fieldOrder(position) {
  const index = POSITION_CODES.indexOf(position);
  return index === -1 ? POSITION_CODES.length : index;
}

export function candidatesForSpot(players, inningIndex, position) {
  const others = players.filter((player) => player.attending && player.positions[inningIndex] !== position);
  const sitting = others.filter((player) => player.positions[inningIndex] === '');
  const playing = others.filter((player) => player.positions[inningIndex] !== '').sort((first, second) => fieldOrder(first.positions[inningIndex]) - fieldOrder(second.positions[inningIndex]));
  return [...sitting, ...playing];
}

export function applyRestoredPlayers(lineup, restoredPlayers) {
  const restoredRows = new Set(restoredPlayers.map((player) => player.sheetRow));
  return {
    players: [...lineup.players, ...restoredPlayers].sort((first, second) => first.sheetRow - second.sheetRow),
    spareRows: lineup.spareRows.filter((sheetRow) => !restoredRows.has(sheetRow)),
  };
}

export function applyRemovedPlayers(lineup, sheetRows) {
  const removedRows = new Set(sheetRows);
  return {
    players: lineup.players.filter((player) => !removedRows.has(player.sheetRow)),
    spareRows: [...lineup.spareRows, ...sheetRows].sort((first, second) => first - second),
  };
}

export function isoDateFromDisplayed(text) {
  const iso = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (iso !== null) return text;
  const american = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/);
  if (american === null) return '';
  const year = american[3].length === 2 ? `20${american[3]}` : american[3];
  return `${year}-${american[1].padStart(2, '0')}-${american[2].padStart(2, '0')}`;
}

export function isoTimeFromDisplayed(text) {
  const clock = text.trim().match(/^(\d{1,2}):(\d{2})\s*(AM|PM)?$/i);
  if (clock === null) return '';
  const meridiem = (clock[3] ?? '').toUpperCase();
  const hour = Number(clock[1]) % 12 + (meridiem === 'PM' ? 12 : 0);
  return `${String(meridiem === '' ? Number(clock[1]) : hour).padStart(2, '0')}:${clock[2]}`;
}

export function scheduleGames(scheduleRows, lineups) {
  return scheduleRows.slice(1).flatMap((cells, index) => {
    const text = (column) => (cells[column] ?? '').trim();
    const id = text(0);
    if (id === '') return [];
    const lineup = lineups.find((candidate) => candidate.gameId === id);
    const game = { id, row: index + 2, date: text(1), time: text(2), location: text(3), opponent: text(4), label: text(5), result: text(6), archived: text(SCHEDULE_ARCHIVED_COLUMN_INDEX).toLowerCase() === 'yes', tabName: lineup?.tabName ?? null };
    return [game.date, game.time, game.location, game.opponent, game.label, game.result].some((value) => value !== '') || lineup !== undefined ? [game] : [];
  });
}

export function headcount(players) {
  const count = (answer) => players.filter((player) => player.rsvp === answer).length;
  return {
    playing: players.filter((player) => player.attending).length,
    yes: count('yes'),
    maybe: count('maybe'),
    waiting: count(''),
    out: count('no'),
  };
}

export function blankPlayerRows(columnA) {
  const headerIndex = columnA.indexOf('Name');
  const endIndex = columnA.indexOf('Open spots');
  if (headerIndex === -1 || endIndex === -1) return [];
  return columnA.slice(headerIndex + 1, endIndex).map((text, offset) => ({ text, sheetRow: headerIndex + 2 + offset })).filter(({ text }) => text === '').map(({ sheetRow }) => sheetRow);
}

export function lastGridRow(columnA) {
  const headerIndex = columnA.indexOf('Name');
  const endIndex = columnA.indexOf('Open spots');
  if (headerIndex === -1 || endIndex <= headerIndex + 1) return null;
  return endIndex;
}

export function gridGrowthRequests(sheetId, lastRow, formulaColumns, extraRows) {
  const lastIndex = lastRow - 1;
  const rows = (startRowIndex, endRowIndex) => ({ sheetId, startRowIndex, endRowIndex });
  return [
    { insertDimension: { range: { sheetId, dimension: 'ROWS', startIndex: lastIndex, endIndex: lastIndex + extraRows }, inheritFromBefore: false } },
    { moveDimension: { source: { sheetId, dimension: 'ROWS', startIndex: lastIndex + extraRows, endIndex: lastIndex + extraRows + 1 }, destinationIndex: lastIndex } },
    ...formulaColumns.map((columnIndex) => ({
      copyPaste: {
        source: { ...rows(lastIndex, lastIndex + 1), startColumnIndex: columnIndex, endColumnIndex: columnIndex + 1 },
        destination: { ...rows(lastIndex + 1, lastIndex + 1 + extraRows), startColumnIndex: columnIndex, endColumnIndex: columnIndex + 1 },
        pasteType: 'PASTE_FORMULA',
      },
    })),
  ];
}

export function rosterPlayerFromRow(cells, sheetRow) {
  const text = (columnIndex) => (cells[columnIndex] ?? '').trim();
  return { sheetRow, name: text(0), prefers: text(1), avoids: text(2), notes: text(3), pronouns: text(4), kicking: text(5), sub: text(6).toLowerCase() === 'yes' };
}

export function localIsoDate(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export function isCompletedGame(lineup, today) {
  return lineup.resultText !== '' || (lineup.isoDate !== '' && lineup.isoDate < today);
}

export function upcomingLineups(lineups, today) {
  return lineups.filter((lineup) => !isCompletedGame(lineup, today));
}

export function isRegularPlayer(rosterPlayers, name) {
  const match = rosterEntryFor(rosterPlayers, name);
  return match !== undefined && !match.sub;
}

export function positionsIn(text) {
  const entered = text.split(',').map((code) => code.trim().toUpperCase());
  return POSITION_CODES.filter((code) => entered.includes(code));
}

export function positionsText(chosenCodes, originalText) {
  const unrecognized = originalText.split(',').map((code) => code.trim()).filter((code) => code !== '' && !POSITION_CODES.includes(code.toUpperCase()));
  return [...POSITION_CODES.filter((code) => chosenCodes.includes(code)), ...unrecognized].join(', ');
}

export function firstBlankRosterRow(names) {
  const blankIndex = names.findIndex((name) => name === '');
  return (blankIndex === -1 ? names.length : blankIndex) + 2;
}

export function rosterNameProblem(name, rosterPlayers, ownSheetRow) {
  if (name === '') return 'Enter a name';
  const duplicate = rosterPlayers.find((player) => player.sheetRow !== ownSheetRow && player.name.toLowerCase() === name.toLowerCase());
  return duplicate === undefined ? null : `${duplicate.name} is already on the roster`;
}

export function rowsWithName(lineups, name) {
  return lineups.flatMap((lineup) => lineup.players
    .filter((player) => player.name.toLowerCase() === name.toLowerCase())
    .map((player) => ({ lineup, sheetRow: player.sheetRow })));
}

export function seasonDates(firstDate, count) {
  const [year, month, day] = firstDate.split('-').map(Number);
  return Array.from({ length: count }, (unused, index) => new Date(Date.UTC(year, month - 1, day + index * 7)).toISOString().slice(0, 10));
}

export function seasonProblem(firstDate, count) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(firstDate)) return 'Pick the date of the first game';
  if (!Number.isInteger(count) || count < 1 || count > 30) return 'Enter a number of games from 1 to 30';
  return null;
}

export function namesFromLines(text) {
  const names = text.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== '');
  return names.filter((name, index) => names.findIndex((other) => other.toLowerCase() === name.toLowerCase()) === index);
}

function rosterEntryFor(rosterPlayers, name) {
  return (rosterPlayers ?? []).find((player) => player.name.toLowerCase() === name.trim().toLowerCase());
}

export function kickingStyleFor(rosterPlayers, name) {
  const match = rosterEntryFor(rosterPlayers, name);
  return match !== undefined && KICKING_STYLES.includes(match.kicking) ? match.kicking : '';
}

export function wouldRatherNotPlay(rosterPlayers, name, position) {
  const match = rosterEntryFor(rosterPlayers, name);
  return match !== undefined && positionsIn(match.avoids).includes(position);
}
