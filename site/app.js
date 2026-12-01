import { canShareImages, saveLineup, shareLineup } from './lineupImage.js';
import { shortNames } from './names.js';
import { readableColors } from './theme.js';
import { reportError } from './errorLog.js';

const FIELD_SPOTS = {
  LF: [48, 152], LC: [118, 92], CF: [200, 64], RC: [282, 92], RF: [352, 152],
  SS: [140, 168], '2B': [260, 168], '3B': [88, 224], '1B': [312, 224],
  P: [200, 266], C: [200, 382],
};
const INFIELD_POSITIONS = ['P', 'C', '1B', '2B', '3B', 'SS'];
const MINIMUM_API_VERSION = 9;
const REFRESH_SECONDS = 10;
const TEAM_CODE_PATTERN = /^[a-z0-9]{12}$/;
const HEX_COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;
const FONT_NAME_PATTERN = /^[A-Za-z0-9 ]{1,40}$/;
const STRIPE_DRAWINGS = ['blend', 'bands', 'candy'];
const STRIPE_HEIGHT_RANGE = [1, 12];
const CANDY_BAND_PIXELS = 6;
const THEME_VARIABLES = {
  primary: '--primary',
  accent: '--accent',
  background: '--background',
  ink: '--ink',
  muted: '--muted',
  border: '--border',
  borderSoft: '--border-soft',
  tint: '--tint',
  faint: '--faint',
  tagBackground: '--tag-bg',
  tagText: '--tag-text',
};
const FIRST_LOAD_RETRY_MILLISECONDS = 5000;
const LONGEST_RETRY_MILLISECONDS = 60000;
const LONGEST_REFRESH_BACKOFF_MULTIPLIER = 8;
const ICON_EMOJI_MAXIMUM_CHARACTERS = 8;
const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';
const CHIP_WIDTH = 78;
const CHIP_TEXT_ROOM = CHIP_WIDTH - 8;
const CHIP_HIT_HEIGHT = 56;
const CHIP_NAME_SIZE = 12;
const LONG_CHIP_NAME_SIZE = 9.5;
const measuringContext = document.createElement('canvas').getContext('2d');
const PAGE_LANGUAGE = document.documentElement.lang;
const andList = new Intl.ListFormat(PAGE_LANGUAGE, { type: 'conjunction' });
const relativeTime = new Intl.RelativeTimeFormat(PAGE_LANGUAGE, { numeric: 'always' });
const COMMENT_TOGGLE_TEXT = 'Anonymous suggestion box';
const COMMENT_CONFIRMATION_MILLISECONDS = 4000;
const WRITE_SETTLE_MILLISECONDS = 16000;
const teamCode = new URLSearchParams(location.search).get('team');

let config = null;
let lineups = [];
let selectedLineup = null;
let selectedInningIndex = 0;
let mode = 'inning';
let refreshInFlight = false;
let lastGoodAt = 0;
let refreshTimer = null;
let failedRefreshes = 0;
let failedLoads = 0;
let commentToggleResetTimer = null;
let lastWriteAt = 0;

function scriptAddress() {
  return window.KICKBALL.workerAddress + '/api/team/' + teamCode;
}

async function readApiResponse(response) {
  let data;
  try {
    data = await response.json();
  } catch (parseError) {
    throw new Error('That link did not answer with lineup data. Check that the team link is complete.');
  }
  if (typeof data.apiVersion !== 'number') throw new Error('The lineup service sent an answer this page cannot read.');
  if (data.apiVersion < MINIMUM_API_VERSION) throw new Error('The lineup service is behind this page. Try again in a few minutes.');
  if (!data.ok) {
    const failure = new Error(data.error);
    failure.reconnect = data.reconnect === true;
    throw failure;
  }
  return data;
}

async function fetchFromScript(address, options) {
  try {
    return await fetch(address, options);
  } catch (networkError) {
    throw new Error('Could not reach the lineups. Check your connection, and that the team link is complete and still works.');
  }
}

async function apiGet(query) {
  const address = query === undefined ? scriptAddress() : scriptAddress() + '?' + new URLSearchParams(query);
  return readApiResponse(await fetchFromScript(address, { cache: 'no-store' }));
}

async function apiPost(path, body) {
  return readApiResponse(await fetchFromScript(scriptAddress() + path, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: JSON.stringify(body),
  }));
}

function applyConfig(settings) {
  Object.keys(THEME_VARIABLES).forEach((key) => {
    if (!HEX_COLOR_PATTERN.test(settings.theme[key])) throw new Error('The sheet sent an invalid color for ' + key);
  });
  const colors = { ...settings.theme, ...readableColors(settings.theme) };
  Object.entries(THEME_VARIABLES).forEach(([key, variable]) => document.documentElement.style.setProperty(variable, colors[key]));
  applyStripe(settings.theme.stripe);
  if (!FONT_NAME_PATTERN.test(settings.font)) throw new Error('The sheet sent an unknown font');
  const fontAddress = 'https://fonts.googleapis.com/css2?family=' + settings.font.replace(/ /g, '+') + ':wght@400;500;600;700&display=swap';
  if (!document.querySelector('link[href="' + fontAddress + '"]')) {
    const fontLink = document.createElement('link');
    fontLink.rel = 'stylesheet';
    fontLink.href = fontAddress;
    document.head.appendChild(fontLink);
  }
  document.documentElement.style.setProperty('--font', "'" + settings.font + "'");
  document.getElementById('team-name').textContent = settings.teamName;
  document.title = settings.teamName;
  const seasonTag = document.getElementById('season-tag');
  seasonTag.textContent = settings.seasonLabel;
  seasonTag.hidden = settings.seasonLabel === '';
  applyIcon(settings.icon);
  document.getElementById('theme-color').content = settings.theme.primary;
  document.getElementById('comment-toggle').hidden = !settings.suggestionBox;
}

let teamManifestAddress = null;

function applyTeamManifest(settings) {
  const icon = (file, size, purpose) => ({ src: new URL('icons/' + file, location.href).href, sizes: size + 'x' + size, type: 'image/png', purpose });
  const manifest = {
    name: settings.teamName,
    short_name: Array.from(settings.teamName).slice(0, 12).join(''),
    start_url: location.pathname + location.search,
    scope: new URL('./', location.href).pathname,
    display: 'standalone',
    background_color: settings.theme.background,
    theme_color: settings.theme.primary,
    icons: [icon('icon-192.png', 192, 'any'), icon('icon-512.png', 512, 'any'), icon('icon-maskable-512.png', 512, 'maskable')],
  };
  if (teamManifestAddress !== null) URL.revokeObjectURL(teamManifestAddress);
  teamManifestAddress = URL.createObjectURL(new Blob([JSON.stringify(manifest)], { type: 'application/manifest+json' }));
  document.getElementById('manifest').href = teamManifestAddress;
}

function stripeBackground({ style, colors }) {
  if (style === 'candy') {
    const bands = colors.map((color, index) => color + ' ' + index * CANDY_BAND_PIXELS + 'px ' + (index + 1) * CANDY_BAND_PIXELS + 'px');
    return 'repeating-linear-gradient(135deg, ' + bands.join(', ') + ')';
  }
  if (style === 'blend') return 'linear-gradient(90deg, ' + colors.join(', ') + ')';
  const segmentPercent = 100 / colors.length;
  const bands = colors.map((color, index) => color + ' ' + index * segmentPercent + '% ' + (index + 1) * segmentPercent + '%');
  return 'linear-gradient(90deg, ' + bands.join(', ') + ')';
}

function applyStripe(stripe) {
  if (!Array.isArray(stripe.colors) || stripe.colors.length === 0 || !stripe.colors.every((color) => HEX_COLOR_PATTERN.test(color))) {
    throw new Error('The sheet sent an invalid list of stripe colors');
  }
  if (!STRIPE_DRAWINGS.includes(stripe.style)) throw new Error('The sheet sent an unknown stripe style');
  if (!Number.isInteger(stripe.height) || stripe.height < STRIPE_HEIGHT_RANGE[0] || stripe.height > STRIPE_HEIGHT_RANGE[1]) {
    throw new Error('The sheet sent an invalid stripe height');
  }
  const accentStripe = document.querySelector('.accent-stripe');
  accentStripe.style.background = stripeBackground(stripe);
  accentStripe.style.height = stripe.height + 'px';
}

function applyIcon(icon) {
  const teamIcon = document.getElementById('team-icon');
  const favicon = document.getElementById('favicon');
  if (icon.startsWith('https://')) {
    const image = document.createElement('img');
    image.src = icon;
    image.alt = '';
    teamIcon.replaceChildren(image);
    favicon.href = icon;
    return;
  }
  const emoji = Array.from(icon).slice(0, ICON_EMOJI_MAXIMUM_CHARACTERS).join('');
  teamIcon.textContent = emoji;
  const faviconMarkup = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><text y=".9em" font-size="90"></text></svg>';
  const faviconDocument = new DOMParser().parseFromString(faviconMarkup, 'image/svg+xml');
  faviconDocument.querySelector('text').textContent = emoji;
  favicon.href = 'data:image/svg+xml,' + encodeURIComponent(new XMLSerializer().serializeToString(faviconDocument));
}

function svgElement(tag, attributes, text) {
  const element = document.createElementNS(SVG_NAMESPACE, tag);
  Object.entries(attributes).forEach(([key, value]) => element.setAttribute(key, value));
  if (text !== undefined) element.textContent = text;
  return element;
}

function showsLineupProblems() {
  return window.captainTools?.isActive?.() === true;
}

const MAYBE_MARK = '?';

function isMaybe(player) {
  return player.rsvp === 'maybe';
}

function chipName(player, shortNameOf) {
  const short = shortNameOf.get(player.name.trim());
  return isMaybe(player) ? short + MAYBE_MARK : short;
}

function chipClass(isProblem, players) {
  if (isProblem) return 'chip problem';
  if (players.length === 0) return 'chip open';
  return players.some(isMaybe) ? 'chip maybe' : 'chip';
}

function chipNameFit(name) {
  const widthAt = (size) => {
    measuringContext.font = `700 ${size}px '${config.font}', sans-serif`;
    return measuringContext.measureText(name).width;
  };
  if (widthAt(CHIP_NAME_SIZE) <= CHIP_TEXT_ROOM) return { class: 'chip-name' };
  if (widthAt(LONG_CHIP_NAME_SIZE) <= CHIP_TEXT_ROOM) return { class: 'chip-name long' };
  return { class: 'chip-name long', textLength: CHIP_TEXT_ROOM, lengthAdjust: 'spacingAndGlyphs' };
}

function drawChip(position, players, openIsProblem, shortNameOf) {
  const [x, y] = FIELD_SPOTS[position];
  const isProblem = showsLineupProblems() && (players.length > 1 || (players.length === 0 && openIsProblem));
  const name = players.length === 0 ? 'open' : players.map((player) => chipName(player, shortNameOf)).join(' + ');
  const spokenNames = players.length === 0 ? 'open' : andList.format(players.map((player) => (isMaybe(player) ? player.name + ', maybe' : player.name)));
  const chip = svgElement('g', {
    class: chipClass(isProblem, players),
    'data-edit-kind': 'spot',
    'data-position': position,
    role: 'img',
    'aria-label': `${position}: ${spokenNames}${isProblem ? ', needs attention' : ''}`,
  });
  chip.appendChild(svgElement('rect', { class: 'chip-hit', x: x - CHIP_WIDTH / 2, y: y - CHIP_HIT_HEIGHT / 2 - 1, width: CHIP_WIDTH, height: CHIP_HIT_HEIGHT }));
  chip.appendChild(svgElement('rect', { class: 'chip-box', x: x - CHIP_WIDTH / 2, y: y - 6, width: CHIP_WIDTH, height: 22, rx: 5 }));
  chip.appendChild(svgElement('rect', { class: 'chip-label-box', x: x - 15, y: y - 18, width: 30, height: 13, rx: 4 }));
  chip.appendChild(svgElement('text', { class: 'chip-label', x, y: y - 8.5 }, position));
  chip.appendChild(svgElement('text', { ...chipNameFit(name), x, y: y + 9.5 }, name));
  return chip;
}

function summarizeInning(inningIndex) {
  const playersByPosition = {};
  const bench = [];
  const problems = [];
  const openPositions = [];
  selectedLineup.players.filter((player) => player.attending).forEach((player) => {
    const position = player.positions[inningIndex];
    if (position === '') {
      bench.push(player);
      return;
    }
    playersByPosition[position] = (playersByPosition[position] || []).concat(player);
  });
  Object.keys(FIELD_SPOTS).forEach((position) => {
    const players = playersByPosition[position] || [];
    if (players.length === 0 && bench.length > 0) openPositions.push(position);
    if (players.length > 1) problems.push(position + ' has ' + andList.format(players.map((player) => player.name)));
  });
  Object.keys(playersByPosition).filter((position) => !FIELD_SPOTS[position]).forEach((position) => {
    problems.push('"' + position + '" is not a field position (' + playersByPosition[position].map((player) => player.name).join(', ') + ')');
  });
  return { playersByPosition, bench, problems, openPositions, openIsProblem: bench.length > 0 };
}

function describeResult(lineup) {
  return lineup.result ? lineup.result.text : lineup.resultText;
}

function renderGameDetails() {
  const details = [describeResult(selectedLineup), selectedLineup.date, selectedLineup.time, selectedLineup.location].filter((detail) => detail !== '');
  document.getElementById('game-details').textContent = details.join(' · ');
}

function renderSubtitle(detail) {
  const subtitle = document.getElementById('subtitle');
  const opponent = document.createElement('strong');
  opponent.textContent = selectedLineup.opponent || 'TBD';
  subtitle.replaceChildren('vs ', opponent, ' · ' + detail);
}

function renderInning() {
  const inning = summarizeInning(selectedInningIndex);
  renderSubtitle('inning ' + selectedLineup.innings[selectedInningIndex]);
  renderGameDetails();

  const chips = document.getElementById('chips');
  const shortNameOf = shortNames(selectedLineup.players.map((player) => player.name));
  chips.replaceChildren(...Object.keys(FIELD_SPOTS).map((position) => drawChip(position, inning.playersByPosition[position] || [], inning.openIsProblem, shortNameOf)));
  document.getElementById('problems').textContent = showsLineupProblems() ? inning.problems.join(' · ') : '';

  const kickers = selectedLineup.players.filter((player) => player.attending);
  renderNameList('kicking-order', 'Kicking order', kickers, true, shortNameOf);
  renderNameList('bench', 'Sitting (' + inning.bench.length + ')', inning.bench, false, shortNameOf);
}

function renderNameList(elementId, headingText, players, numbered, shortNameOf) {
  const element = document.getElementById(elementId);
  element.replaceChildren();
  if (players.length === 0) return;
  const heading = document.createElement('h2');
  heading.textContent = headingText;
  const list = document.createElement('ul');
  players.forEach((player, index) => {
    const item = document.createElement('li');
    item.dataset.editKind = numbered ? 'kicker' : 'player';
    item.dataset.row = player.sheetRow;
    if (numbered) {
      const order = document.createElement('span');
      order.className = 'order';
      order.textContent = index + 1;
      item.appendChild(order);
    }
    const name = document.createElement('span');
    name.className = 'person-name';
    name.textContent = shortNameOf.get(player.name.trim());
    item.append(name);
    if (isMaybe(player)) item.append(maybeMark());
    list.appendChild(item);
  });
  element.append(heading, list);
}

function maybeMark() {
  const mark = document.createElement('span');
  mark.className = 'maybe-mark';
  mark.textContent = MAYBE_MARK;
  mark.title = 'Maybe';
  return mark;
}

function tableCell(tag, text, className) {
  const cell = document.createElement(tag);
  cell.textContent = text;
  if (className) cell.className = className;
  return cell;
}

function personCell(name) {
  const cell = tableCell('td', '', 'name');
  const text = document.createElement('span');
  text.className = 'person-name';
  text.textContent = name;
  cell.append(text);
  return cell;
}

function tableRow(cells) {
  const row = document.createElement('tr');
  row.append(...cells);
  return row;
}

function nameCell(player) {
  const cell = personCell(player.name);
  if (isMaybe(player)) cell.append(maybeMark());
  return cell;
}

function renderWholeGame() {
  renderSubtitle('whole game, in kicking order');
  renderGameDetails();
  const headerRow = tableRow([
    tableCell('th', '#'),
    tableCell('th', 'Player', 'name'),
    ...selectedLineup.innings.map((inning) => tableCell('th', inning)),
    tableCell('th', 'Played'),
  ]);
  const playerRows = selectedLineup.players.filter((player) => player.attending).map((player, kickingIndex) => {
    const inningsPlayed = player.positions.filter((position) => position !== '').length;
    return tableRow([
      tableCell('td', kickingIndex + 1, 'kicking-order'),
      nameCell(player),
      ...player.positions.map((position) => (position === '' ? tableCell('td', 'sit', 'sat') : tableCell('td', position))),
      tableCell('td', inningsPlayed + ' of ' + selectedLineup.innings.length, 'played'),
    ]);
  });
  document.getElementById('summary').replaceChildren(headerRow, ...playerRows);

  const inningsByProblem = new Map();
  selectedLineup.innings.forEach((inning, inningIndex) => {
    const summary = summarizeInning(inningIndex);
    [...summary.openPositions.map((position) => position + ' is open'), ...summary.problems].forEach((problem) => {
      inningsByProblem.set(problem, (inningsByProblem.get(problem) || []).concat(inning));
    });
  });
  const problems = [...inningsByProblem].map(([problem, innings]) => {
    if (innings.length === selectedLineup.innings.length) return problem + ' every inning';
    return problem + (innings.length === 1 ? ' in inning ' : ' in innings ') + andList.format(innings);
  });
  document.getElementById('problems').textContent = showsLineupProblems() ? problems.join(' · ') : '';
  document.getElementById('bench').replaceChildren();
  document.getElementById('kicking-order').replaceChildren();
}

function seasonTotals(playedLineups) {
  const totalsByName = new Map();
  lineups.forEach((lineup) => {
    lineup.players.forEach((player) => {
      if (!totalsByName.has(player.name)) {
        totalsByName.set(player.name, { name: player.name, games: 0, played: 0, sat: 0, infield: 0, outfield: 0 });
      }
    });
  });
  playedLineups.forEach((lineup) => {
    lineup.players.filter((player) => player.attending).forEach((player) => {
      const totals = totalsByName.get(player.name);
      totals.games += 1;
      player.positions.forEach((position) => {
        if (position === '') totals.sat += 1;
        else totals.played += 1;
        if (INFIELD_POSITIONS.includes(position)) totals.infield += 1;
        else if (FIELD_SPOTS[position]) totals.outfield += 1;
      });
    });
  });
  return [...totalsByName.values()];
}

function renderSeason() {
  const playedLineups = lineups.filter((lineup) => lineup.played);
  document.getElementById('subtitle').textContent = playedLineups.length === 0
    ? 'Season totals: no games played yet'
    : `Season totals in innings · ${playedLineups.length} of ${lineups.length} games played`;
  const headerRow = tableRow([
    tableCell('th', 'Player', 'name'),
    ...['Games', 'Played', 'Sat', 'Infield', 'Outfield'].map((heading) => tableCell('th', heading)),
  ]);
  const playerRows = seasonTotals(playedLineups).map((totals) => tableRow([
    personCell(totals.name),
    tableCell('td', totals.games, totals.games === 0 ? 'sat' : ''),
    tableCell('td', totals.played, totals.games === 0 ? 'sat' : ''),
    tableCell('td', totals.sat, totals.sat === 0 ? 'sat' : ''),
    tableCell('td', totals.infield),
    tableCell('td', totals.outfield),
  ]));
  document.getElementById('summary').replaceChildren(headerRow, ...playerRows);
  document.getElementById('problems').textContent = '';
  document.getElementById('game-details').textContent = '';
  document.getElementById('bench').replaceChildren();
  document.getElementById('kicking-order').replaceChildren();
}

const SHARE_FEEDBACK_MILLISECONDS = 2500;

async function makeLineupImage(imageButton, makeImage, failureTitle) {
  const label = imageButton.textContent;
  imageButton.disabled = true;
  imageButton.textContent = 'Making the image…';
  try {
    const outcome = await makeImage();
    imageButton.textContent = outcome === 'downloaded' ? 'Image saved' : label;
  } catch (error) {
    imageButton.textContent = label;
    showFailure(failureTitle, error);
  } finally {
    imageButton.disabled = false;
    setTimeout(() => { imageButton.textContent = label; }, SHARE_FEEDBACK_MILLISECONDS);
  }
}

function shareCurrentLineup(shareButton) {
  return makeLineupImage(shareButton, () => shareLineup(selectedLineup, config), 'Could not share the lineup');
}

function saveCurrentLineup(saveButton) {
  return makeLineupImage(saveButton, async () => {
    await saveLineup(selectedLineup, config);
    return 'downloaded';
  }, 'Could not save the lineup image');
}

function canShareLineup() {
  return selectedLineup !== null && selectedLineup.players.some((player) => player.attending);
}

function render() {
  const nobodyIn = mode !== 'season' && !selectedLineup.players.some((player) => player.attending);
  document.getElementById('lineup-image').hidden = !canShareLineup() || mode === 'season' || showsLineupProblems();
  document.getElementById('lineup-note').hidden = !nobodyIn || showsLineupProblems();
  document.getElementById('field').style.display = mode === 'inning' && !nobodyIn ? '' : 'none';
  document.getElementById('summary').hidden = mode === 'inning' || nobodyIn;
  if (mode === 'inning') renderInning();
  if (mode === 'game') renderWholeGame();
  if (mode === 'season') renderSeason();
  window.captainTools?.afterRender();
  const seasonButton = document.getElementById('season-button');
  seasonButton.classList.toggle('selected', mode === 'season');
  seasonButton.setAttribute('aria-pressed', String(mode === 'season'));
  document.querySelectorAll('#innings button').forEach((button) => {
    const matchesInning = mode !== 'inning' || Number(button.dataset.inningIndex) === selectedInningIndex;
    const isSelected = button.dataset.mode === mode && matchesInning;
    button.classList.toggle('selected', isSelected);
    button.setAttribute('aria-pressed', String(isSelected));
  });
}

function modeButton(label, buttonMode, inningIndex) {
  const button = document.createElement('button');
  button.textContent = label;
  button.dataset.mode = buttonMode;
  if (buttonMode === 'inning') button.dataset.inningIndex = inningIndex;
  else button.className = 'wide';
  button.addEventListener('click', () => {
    mode = buttonMode;
    if (buttonMode === 'inning') selectedInningIndex = inningIndex;
    render();
  });
  return button;
}

function selectLineup(tabName) {
  selectedLineup = lineups.find((lineup) => lineup.tabName === tabName);
  selectedInningIndex = Math.min(selectedInningIndex, selectedLineup.innings.length - 1);
  document.getElementById('innings').replaceChildren(
    ...selectedLineup.innings.map((inning, index) => modeButton(inning, 'inning', index)),
    modeButton('All', 'game'),
  );
  render();
}

function populateGameOptions() {
  const game = document.getElementById('game');
  game.replaceChildren(...lineups.map((lineup) => {
    const option = document.createElement('option');
    option.value = lineup.tabName;
    const labelWithDate = lineup.date === '' || lineup.label.includes(lineup.date) ? lineup.label : `${lineup.label} (${lineup.date})`;
    option.textContent = lineup.opponent === '' ? labelWithDate : `${labelWithDate} vs ${lineup.opponent}`;
    return option;
  }));
}

function start(data) {
  config = data.config;
  applyConfig(config);
  applyTeamManifest(config);
  lineups = data.lineups;
  const game = document.getElementById('game');
  game.addEventListener('change', () => {
    selectLineup(game.value);
    resetCommentToggle();
  });
  document.getElementById('season-button').addEventListener('click', () => {
    mode = 'season';
    render();
  });
  document.getElementById('share-lineup').hidden = !canShareImages();
  document.getElementById('share-lineup').addEventListener('click', (event) => shareCurrentLineup(event.currentTarget));
  document.getElementById('save-lineup').addEventListener('click', (event) => saveCurrentLineup(event.currentTarget));
  document.getElementById('comment-toggle').addEventListener('click', () => setCommentFormOpen(true));
  document.getElementById('comment-cancel').addEventListener('click', () => setCommentFormOpen(false));
  document.getElementById('comment-form').addEventListener('submit', submitCommentForm);
  clearFailure();
  showProblems(data.problems ?? []);
  document.getElementById('status').hidden = true;
  document.getElementById('view').hidden = false;
  if (lineups.length === 0) showEmptySeason();
  else showSeason(startingTabName(data));
  document.addEventListener('visibilitychange', scheduleRefresh);
  scheduleRefresh();
}

function startingTabName(data) {
  return (lineups.find((lineup) => lineup.tabName === data.activeTabName)
    || lineups.find((lineup) => !lineup.played)
    || lineups[lineups.length - 1]).tabName;
}

function showSeason(tabName) {
  document.getElementById('view').classList.remove('empty-season');
  document.getElementById('empty-season-note').hidden = true;
  populateGameOptions();
  showLineup(tabName);
}

function showEmptySeason() {
  selectedLineup = null;
  document.getElementById('lineup-image').hidden = true;
  document.getElementById('view').classList.add('empty-season');
  document.getElementById('empty-season-note').hidden = false;
  window.captainTools?.afterRender();
}

async function reloadLineups(tabNameToSelect, captainAccessToken) {
  const data = captainAccessToken === undefined ? await apiGet() : await apiPost('/fresh', { accessToken: captainAccessToken });
  lineups = data.lineups;
  showUpdated(Date.parse(data.readAt));
  showProblems(data.problems ?? []);
  saveLineups();
  if (lineups.length === 0) {
    showEmptySeason();
    return lineups;
  }
  const lineupToSelect = lineups.find((lineup) => lineup.tabName === tabNameToSelect) ?? lineups.find((lineup) => lineup.tabName === selectedLineup?.tabName) ?? lineups[0];
  showSeason(lineupToSelect.tabName);
  return lineups;
}

function showLineup(tabName) {
  document.getElementById('game').value = tabName;
  selectLineup(tabName);
}

function selectInning(inningIndex) {
  mode = 'inning';
  selectedInningIndex = inningIndex;
  render();
}

function scheduleRefresh() {
  clearTimeout(refreshTimer);
  if (document.hidden || refreshInFlight) return;
  const backoff = Math.min(2 ** failedRefreshes, LONGEST_REFRESH_BACKOFF_MULTIPLIER);
  refreshTimer = setTimeout(refresh, REFRESH_SECONDS * 1000 * backoff);
}

async function readForRefresh(watchingWholeTeam) {
  if (window.captainTools?.signedIn() !== true) return apiGet(watchingWholeTeam ? undefined : { tab: selectedLineup.tabName });
  const accessToken = window.captainTools.unexpiredAccessToken();
  if (accessToken === null) return null;
  const team = await apiPost('/fresh', { accessToken, fromCache: true });
  if (watchingWholeTeam) return team;
  const lineup = team.lineups.find((candidate) => candidate.tabName === selectedLineup.tabName);
  if (lineup === undefined) throw new Error(`Tab "${selectedLineup.tabName}" is no longer a current lineup tab`);
  return { lineup, readAt: team.readAt };
}

async function refresh() {
  refreshInFlight = true;
  const startedAt = Date.now();
  const watchingWholeTeam = selectedLineup === null;
  let fresh;
  try {
    fresh = await readForRefresh(watchingWholeTeam);
  } catch (error) {
    refreshInFlight = false;
    failedRefreshes += 1;
    showFailure('Live update failed, showing the lineup from ' + describeAge(lastGoodAt), error, { retrying: true });
    scheduleRefresh();
    return;
  }
  refreshInFlight = false;
  if (fresh === null) {
    scheduleRefresh();
    return;
  }
  failedRefreshes = 0;
  if (startedAt < lastWriteAt + WRITE_SETTLE_MILLISECONDS || window.captainTools?.hasPendingSaves() === true) {
    scheduleRefresh();
    return;
  }
  if (watchingWholeTeam) applyWholeTeam(fresh);
  else applyRefresh(fresh.lineup, Date.parse(fresh.readAt));
}

function applyWholeTeam(data) {
  showUpdated(Date.parse(data.readAt));
  clearFailure();
  if (data.lineups.length > 0) {
    lineups = data.lineups;
    saveLineups();
    showSeason(startingTabName(data));
  }
  scheduleRefresh();
}

function showUpdated(timestamp) {
  lastGoodAt = timestamp;
  const time = new Date(timestamp).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  document.getElementById('updated').textContent = 'Updated ' + time;
}

function applyRefresh(freshLineup, readAt) {
  showUpdated(readAt);
  const index = lineups.findIndex((lineup) => lineup.tabName === freshLineup.tabName);
  const changed = JSON.stringify(lineups[index]) !== JSON.stringify(freshLineup);
  lineups[index] = freshLineup;
  clearFailure();
  if (changed) saveLineups();
  if (selectedLineup.tabName === freshLineup.tabName) {
    if (changed) selectLineup(freshLineup.tabName);
    else selectedLineup = freshLineup;
  }
  scheduleRefresh();
}

function setCommentFormOpen(open) {
  document.getElementById('comment-form').hidden = !open;
  document.getElementById('comment-toggle').hidden = open || !config.suggestionBox;
  if (open) {
    resetCommentToggle();
    document.getElementById('comment-text').focus();
  }
}

function resetCommentToggle() {
  clearTimeout(commentToggleResetTimer);
  document.getElementById('comment-toggle').textContent = COMMENT_TOGGLE_TEXT;
  document.getElementById('comment-status').textContent = '';
}

async function submitCommentForm(event) {
  event.preventDefault();
  const commentText = document.getElementById('comment-text');
  const submitButton = document.getElementById('comment-submit');
  const commentStatus = document.getElementById('comment-status');
  submitButton.disabled = true;
  commentStatus.textContent = 'Sending…';
  try {
    await apiPost('/comment', { action: 'comment', tab: selectedLineup.tabName, text: commentText.value });
  } catch (error) {
    submitButton.disabled = false;
    commentStatus.textContent = 'Could not send: ' + error.message;
    return;
  }
  submitButton.disabled = false;
  commentText.value = '';
  commentStatus.textContent = '';
  setCommentFormOpen(false);
  document.getElementById('comment-toggle').textContent = "Thanks, it's in the box!";
  commentToggleResetTimer = setTimeout(resetCommentToggle, COMMENT_CONFIRMATION_MILLISECONDS);
}

function showFailure(title, error, { retrying = false } = {}) {
  reportError(error, title);
  const panel = document.getElementById('error-panel');
  const heading = document.createElement('strong');
  heading.textContent = title;
  const detail = document.createElement('div');
  detail.textContent = error instanceof Error ? error.message : String(error);
  panel.replaceChildren(heading, detail);
  if (retrying) {
    const hint = document.createElement('div');
    hint.className = 'error-hint';
    hint.textContent = 'This page keeps trying on its own.';
    if (error instanceof Error && error.reconnect === true) {
      const reconnectLink = document.createElement('a');
      reconnectLink.href = new URL('start.html?reconnect=' + teamCode, location.href).href;
      reconnectLink.textContent = 'Captain: reconnect here';
      hint.append(' ', reconnectLink);
    }
    panel.append(hint);
  }
  panel.hidden = false;
}

function showProblems(problems) {
  const panel = document.getElementById('problem-panel');
  panel.replaceChildren(...problems.map((problem) => {
    const line = document.createElement('div');
    line.textContent = problem;
    return line;
  }));
  panel.hidden = problems.length === 0;
}

function clearFailure() {
  document.getElementById('error-panel').hidden = true;
}

function savedLineupsKey() {
  return 'lineups:v' + MINIMUM_API_VERSION + ':' + teamCode;
}

function saveLineups() {
  try {
    localStorage.setItem(savedLineupsKey(), JSON.stringify({ savedAt: Date.now(), config, lineups }));
  } catch (storageUnavailable) {
    return;
  }
}

function savedLineups() {
  try {
    return JSON.parse(localStorage.getItem(savedLineupsKey()));
  } catch (storageUnavailable) {
    return null;
  }
}

function describeAge(savedAt) {
  const minutes = Math.round((Date.now() - savedAt) / 60000);
  if (minutes < 1) return 'less than a minute ago';
  if (minutes < 60) return relativeTime.format(-minutes, 'minute');
  const hours = Math.round(minutes / 60);
  if (hours < 48) return relativeTime.format(-hours, 'hour');
  return relativeTime.format(-Math.round(hours / 24), 'day');
}

async function loadLineups() {
  let data;
  try {
    data = await apiGet();
  } catch (error) {
    const saved = savedLineups();
    if (saved === null) {
      showLoadFailure(error);
      return;
    }
    start(saved);
    showUpdated(saved.savedAt);
    showFailure('Showing the lineup saved ' + describeAge(saved.savedAt), error, { retrying: true });
    return;
  }
  start(data);
  showUpdated(Date.parse(data.readAt));
  saveLineups();
}

function showLoadFailure(error) {
  showFailure('Could not load the lineups', error, { retrying: true });
  document.getElementById('status').textContent = 'Trying again…';
  failedLoads += 1;
  setTimeout(loadLineups, Math.min(FIRST_LOAD_RETRY_MILLISECONDS * 2 ** (failedLoads - 1), LONGEST_RETRY_MILLISECONDS));
}

window.addEventListener('error', (event) => showFailure('Something broke in this page, reload to try again', event.error || event.message));
window.addEventListener('unhandledrejection', (event) => showFailure('Something broke in this page, reload to try again', event.reason));

window.fieldView = {
  teamCode,
  currentLineup: () => selectedLineup,
  allLineups: () => lineups,
  reloadLineups,
  showLineup,
  selectInning,
  canShareLineup,
  shareLineup: shareCurrentLineup,
  currentInningIndex: () => selectedInningIndex,
  inFieldMode: () => mode === 'inning',
  rerender: () => (selectedLineup === null ? window.captainTools?.afterRender() : render()),
  currentConfig: () => config,
  previewConfig: (settings) => applyConfig(settings),
  saveConfig(settings) {
    config = settings;
    applyConfig(settings);
    applyTeamManifest(settings);
    saveLineups();
  },
  changed() {
    lastWriteAt = Date.now();
    showUpdated(lastWriteAt);
    saveLineups();
    window.fieldView.rerender();
  },
  refreshNow() {
    if (!refreshInFlight) refresh();
  },
  showMessage: showFailure,
};

if (TEAM_CODE_PATTERN.test(teamCode || '')) {
  loadLineups();
} else {
  const setupLink = document.createElement('a');
  setupLink.href = 'start.html';
  setupLink.textContent = 'set up your own team';
  document.getElementById('status').replaceChildren('This link is missing its team code. Ask your captain for the team link, or ', setupLink, '.');
}

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
