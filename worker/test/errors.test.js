import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { ERRORS_PER_HOUR } from '../src/errors.js';
import { deviceSummary } from '../../site/errorLog.js';
import { SLUG, environmentWithTeam, googleWithLineups, noContext, withGoogle } from './support.js';

const report = (body) => new Request(`https://worker.test/api/team/${SLUG}/error`, { method: 'POST', body: JSON.stringify(body) });
const send = async (environment, body) => (await worker.fetch(report(body), environment, noContext)).json();
const appends = (calls) => calls.filter((call) => call.method === 'POST' && call.address.includes(':append'));
const REPORT = { view: 'captain', where: 'Amy B: Yes', message: 'Google could not save the change (500)', detail: 'Error: Google could not save\n    at sheetsRequest', device: 'iPhone Safari' };

test('an error report is appended to the Errors tab', async () => {
  const environment = await environmentWithTeam();
  await withGoogle(googleWithLineups([]), async (calls) => {
    assert.equal((await send(environment, REPORT)).ok, true);
    const [call] = appends(calls);
    assert.match(decodeURIComponent(call.address), /'Errors'!A:F/);
    const [row] = JSON.parse(call.body).values;
    assert.deepEqual(row.slice(1), ['captain', 'Amy B: Yes', 'Google could not save the change (500)', 'iPhone Safari', REPORT.detail]);
  });
});

test('a sheet without an Errors tab gets a hidden one with a header', async () => {
  const environment = await environmentWithTeam();
  let appendAttempts = 0;
  const missingTab = googleWithLineups([], (call) => {
    if (!call.address.includes(':append')) return undefined;
    appendAttempts += 1;
    return appendAttempts === 1 ? new Response('{}', { status: 400 }) : Response.json({});
  });
  await withGoogle(missingTab, async (calls) => {
    assert.equal((await send(environment, REPORT)).ok, true);
    const created = calls.find((call) => call.address.endsWith(':batchUpdate'));
    assert.deepEqual(JSON.parse(created.body).requests[0].addSheet.properties, { title: 'Errors', hidden: true });
    const header = calls.find((call) => call.method === 'PUT');
    assert.deepEqual(JSON.parse(header.body).values, [['Time', 'View', 'Where', 'Message', 'Device', 'Detail']]);
  });
});

test('reports with no message or an unknown view never reach the sheet, and long fields are cut', async () => {
  const environment = await environmentWithTeam();
  await withGoogle(googleWithLineups([]), async (calls) => {
    assert.match((await send(environment, { ...REPORT, message: '  ' })).error, /no message/);
    assert.match((await send(environment, { ...REPORT, view: 'admin' })).error, /Unknown view/);
    assert.equal(appends(calls).length, 0);
    await send(environment, { ...REPORT, message: 'x'.repeat(900) });
    assert.equal(JSON.parse(appends(calls)[0].body).values[0][3].length, 500);
  });
});

test('error reports beyond the hourly limit are refused without writing to the sheet', async () => {
  const environment = await environmentWithTeam();
  await withGoogle(googleWithLineups([]), async (calls) => {
    for (let count = 0; count < ERRORS_PER_HOUR; count += 1) assert.equal((await send(environment, { ...REPORT, message: `error ${count}` })).ok, true);
    assert.match((await send(environment, REPORT)).error, /Too many error reports/);
    assert.equal(appends(calls).length, ERRORS_PER_HOUR);
  });
});

test('the device is reduced to a platform and browser', () => {
  assert.equal(deviceSummary('Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1'), 'iPhone Safari');
  assert.equal(deviceSummary('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36'), 'Android Chrome');
  assert.equal(deviceSummary('Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/130.0 Mobile/15E148 Safari/604.1'), 'iPhone Chrome');
  assert.equal(deviceSummary('curl/8.0'), 'Other Other');
});
