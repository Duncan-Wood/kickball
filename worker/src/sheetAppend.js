const SHEETS_ADDRESS = 'https://sheets.googleapis.com/v4/spreadsheets';

function sheetsSend(accessToken, path, method, body) {
  return fetch(`${SHEETS_ADDRESS}/${path}`, {
    method,
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function lastColumn(header) {
  return String.fromCharCode('A'.charCodeAt(0) + header.length - 1);
}

export async function appendRow(accessToken, spreadsheetId, { tabName, header, hidden = false }, row) {
  const address = `${spreadsheetId}/values/${encodeURIComponent(`'${tabName}'!A:${lastColumn(header)}`)}:append?valueInputOption=RAW`;
  let response = await sheetsSend(accessToken, address, 'POST', { values: [row] });
  if (response.status === 400) {
    const created = await sheetsSend(accessToken, `${spreadsheetId}:batchUpdate`, 'POST', { requests: [{ addSheet: { properties: { title: tabName, hidden } } }] });
    if (!created.ok) throw new Error(`Could not create the ${tabName} tab (${created.status})`);
    await sheetsSend(accessToken, `${spreadsheetId}/values/${encodeURIComponent(`'${tabName}'!A1:${lastColumn(header)}1`)}?valueInputOption=RAW`, 'PUT', { values: [header] });
    response = await sheetsSend(accessToken, address, 'POST', { values: [row] });
  }
  return response;
}
