import { CONFIG_FIELDS, FONTS, STRIPE_STYLES, configFromSettings, settingProblem, settingsFromConfig, settingsWithDefaults } from '../teamSettings.js';
import { COMMENTS_TAB_NAME } from '../template.js';
import { button, formField, node, selectField } from './dom.js';
import { removeCoCaptain } from './captains.js';
import { createInvite } from './sheetApi.js';
import { saveTeamSettings } from './settings.js';
import { captain } from './state.js';
import { autosave, setStatus } from './status.js';

const CHOICES = {
  stripe: STRIPE_STYLES.map((style) => [style, style]),
  font: FONTS.map((font) => [font, font]),
  toggle: [['On', 'On'], ['Off', 'Off']],
};
const INPUT_TYPES = { text: 'text', icon: 'text' };
const HEX_PATTERN = /^#[0-9a-f]{6}$/;

function colorField(field, value, commit) {
  const label = node('label', undefined, field.label);
  const row = node('span', 'color-row');
  const picker = node('input');
  picker.type = 'color';
  picker.name = field.key;
  picker.value = value;
  const hex = node('input');
  hex.type = 'text';
  hex.value = value;
  hex.maxLength = 7;
  hex.autocomplete = 'off';
  hex.spellcheck = false;
  hex.setAttribute('aria-label', `${field.label} hex code`);
  picker.addEventListener('input', () => { hex.value = picker.value; });
  hex.addEventListener('input', () => {
    const typed = hex.value.trim().toLowerCase();
    const withHash = typed.startsWith('#') ? typed : `#${typed}`;
    if (HEX_PATTERN.test(withHash)) picker.value = withHash;
  });
  hex.addEventListener('blur', () => {
    hex.value = picker.value;
    commit();
  });
  picker.addEventListener('change', commit);
  row.append(picker, hex);
  label.append(row);
  return label;
}

function sheetAddress(sheetId) {
  const address = `https://docs.google.com/spreadsheets/d/${captain.spreadsheetId}/edit`;
  return sheetId === undefined ? address : `${address}#gid=${sheetId}`;
}

function externalLink(text, address) {
  const link = node('a', 'panel-link', text);
  link.href = address;
  link.target = '_blank';
  link.rel = 'noopener';
  link.setAttribute('aria-label', `${text.replace(/\s*↗$/, '')} (opens in a new tab)`);
  return link;
}

function suggestionsLink() {
  const commentsTab = captain.tabs.get(COMMENTS_TAB_NAME);
  if (commentsTab === undefined) return [];
  const note = node('span', 'field-note');
  note.append(externalLink('Read suggestions ↗', sheetAddress(commentsTab.sheetId)));
  return [note];
}

function fieldFor(field, value, commit) {
  let control;
  if (field.kind === 'color') {
    control = colorField(field, value, commit);
  } else if (field.kind in CHOICES) {
    control = selectField(field.label, field.key, CHOICES[field.kind], value);
    const select = control.querySelector('select');
    select.addEventListener('change', commit);
  } else {
    control = formField(field.label, INPUT_TYPES[field.kind], field.key, value);
    const input = control.querySelector('input');
    input.addEventListener('blur', commit);
    input.addEventListener('keydown', (event) => { if (event.key === 'Enter') input.blur(); });
  }
  if (field.key !== 'suggestionBox') return control;
  const group = node('div', 'field-group');
  group.append(control, ...suggestionsLink());
  return group;
}

function valuesFrom(form) {
  const fields = new FormData(form);
  return Object.fromEntries(CONFIG_FIELDS.map(({ key }) => [key, fields.get(key).trim()]));
}

function previewIfValid(values) {
  const hasProblem = CONFIG_FIELDS.some((field) => values[field.key] !== '' && settingProblem(field, values[field.key]) !== null);
  if (!hasProblem) window.fieldView.previewConfig(configFromSettings(settingsWithDefaults(values)));
}

function linkRow(labelText, link) {
  const row = button('', 'share-link', () => {
    navigator.clipboard.writeText(link).then(() => setStatus(`${labelText} copied`), () => setStatus('Could not copy the link', { isError: true }));
  });
  const text = node('span', 'share-link-text');
  text.append(node('span', 'share-link-label', labelText), node('span', 'share-link-address', link.replace(/^https?:\/\//, '')));
  row.append(text, node('span', 'share-link-action', 'Copy'));
  return row;
}

const INVITE_CODE_LETTERS = 'abcdefghijklmnopqrstuvwxyz0123456789';

function newInviteCode() {
  return Array.from(crypto.getRandomValues(new Uint8Array(20)), (byte) => INVITE_CODE_LETTERS[byte % INVITE_CODE_LETTERS.length]).join('');
}

function sendInvite(link) {
  const code = newInviteCode();
  const teamName = settingsFromConfig(window.fieldView.currentConfig()).teamName;
  const text = `You're a co-captain of ${teamName}. Open this link to edit the lineup: ${link}#invite=${code}`;
  const sent = navigator.share === undefined
    ? navigator.clipboard.writeText(text).then(() => setStatus('Invite copied'))
    : navigator.share({ text }).catch((error) => (error.name === 'AbortError' ? undefined : Promise.reject(error)));
  Promise.all([createInvite(code), sent]).catch((error) => setStatus(`The invite link will not work: ${error.message}`, { isError: true }));
}

function inviteRow(link) {
  const row = button('', 'share-link', () => sendInvite(link));
  const text = node('span', 'share-link-text');
  text.append(node('span', 'share-link-label', '+ Invite a co-captain'));
  row.append(text, node('span', 'share-link-action', navigator.share === undefined ? 'Copy' : 'Share'));
  return row;
}

function captainRow(person) {
  const row = node('div', 'share-link');
  const text = node('span', 'share-link-text');
  text.append(node('span', 'share-link-label', person.name || person.emailAddress), node('span', 'share-link-address', person.emailAddress));
  row.append(text, person.isOwner ? node('span', 'captain-role', 'Captain') : button('Remove', 'share-link-action', () => removeCoCaptain(person)));
  return row;
}

function captainsCard(link) {
  const card = node('div', 'captains-card');
  if (captain.captainsError !== null) card.append(node('p', 'captain-hint', captain.captainsError));
  else if (captain.captains === null) card.append(node('p', 'captain-hint', 'Loading captains…'));
  else card.append(...captain.captains.map(captainRow));
  card.append(inviteRow(link));
  return card;
}

function shareLinkRows() {
  const link = `${location.origin}${location.pathname}?team=${window.fieldView.teamCode}`;
  const links = node('div', 'share-links');
  links.append(linkRow('Link for players', link));
  return [node('p', 'captain-subheading', 'Captains'), captainsCard(link), links];
}

function redrawPanel() {
  window.fieldView.previewConfig(window.fieldView.currentConfig());
  captain.panelStale = true;
  window.fieldView.rerender();
}

function settingRefusal(field, value) {
  if (value === '') return field.key === 'teamName' ? 'The team name can\'t be empty' : null;
  const problem = settingProblem(field, value);
  return problem === null ? null : `"${field.label}" ${problem}`;
}

export function teamPanel() {
  let savedValues = settingsFromConfig(window.fieldView.currentConfig());
  const form = node('form', 'game-editor team-editor');
  form.addEventListener('submit', (event) => event.preventDefault());
  const commitFor = (field) => () => {
    const value = valuesFrom(form)[field.key];
    if (value === savedValues[field.key]) return;
    const refusal = settingRefusal(field, value);
    if (refusal !== null) {
      setStatus(refusal, { isError: true });
      redrawPanel();
      return;
    }
    const previous = savedValues;
    const next = { ...savedValues, [field.key]: value };
    savedValues = next;
    autosave(() => saveTeamSettings(next, previous), `${field.label} saved`).then((ok) => {
      if (!ok) redrawPanel();
    });
  };
  form.append(...CONFIG_FIELDS.map((field) => fieldFor(field, savedValues[field.key], commitFor(field))));
  form.addEventListener('input', () => previewIfValid(valuesFrom(form)));
  return [form, ...shareLinkRows()];
}

