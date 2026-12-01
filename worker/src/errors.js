import { ERRORS_TAB_NAME } from '../../site/template.js';
import { appendRow } from './sheetAppend.js';

export const ERRORS_PER_HOUR = 30;
const VIEWS = ['player', 'captain'];
const FIELD_LENGTHS = { where: 200, message: 500, detail: 1500, device: 40 };

export function validatedErrorReport(report) {
  if (!VIEWS.includes(report.view)) throw new Error(`Unknown view "${report.view}"`);
  const fields = Object.fromEntries(Object.entries(FIELD_LENGTHS).map(([key, length]) => [key, String(report[key] ?? '').trim().slice(0, length)]));
  if (fields.message === '') throw new Error('Error report has no message');
  return { view: report.view, ...fields };
}

export async function appendErrorReport(accessToken, spreadsheetId, { view, where, message, detail, device }, now = new Date()) {
  const header = ['Time', 'View', 'Where', 'Message', 'Device', 'Detail'];
  const response = await appendRow(accessToken, spreadsheetId, { tabName: ERRORS_TAB_NAME, header, hidden: true }, [now.toISOString(), view, where, message, device, detail]);
  if (!response.ok) throw new Error(`Could not record the error (${response.status})`);
}
