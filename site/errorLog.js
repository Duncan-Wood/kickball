const TEAM_CODE_PATTERN = /^[a-z0-9]{12}$/;
const REPORTS_PER_PAGE = 20;
const DEVICES = [[/iPhone|iPad/, 'iPhone'], [/Android/, 'Android'], [/Macintosh/, 'Mac'], [/Windows/, 'Windows'], [/CrOS/, 'Chromebook'], [/Linux/, 'Linux']];
const BROWSERS = [[/EdgA?\//, 'Edge'], [/FxiOS|Firefox\//, 'Firefox'], [/CriOS|Chrome\//, 'Chrome'], [/Safari\//, 'Safari']];

const reportedMessages = new Set();

function firstMatch(patterns, text) {
  return patterns.find(([pattern]) => pattern.test(text))?.[1] ?? 'Other';
}

export function deviceSummary(userAgent) {
  return `${firstMatch(DEVICES, userAgent)} ${firstMatch(BROWSERS, userAgent)}`;
}

export function reportError(error, where) {
  const teamCode = new URLSearchParams(location.search).get('team') ?? '';
  const message = error instanceof Error ? error.message : String(error);
  if (!TEAM_CODE_PATTERN.test(teamCode) || reportedMessages.has(message) || reportedMessages.size >= REPORTS_PER_PAGE) return;
  reportedMessages.add(message);
  fetch(`${window.KICKBALL.workerAddress}/api/team/${teamCode}/error`, {
    method: 'POST',
    keepalive: true,
    headers: { 'Content-Type': 'text/plain' },
    body: JSON.stringify({
      view: window.captainTools?.signedIn() === true ? 'captain' : 'player',
      where: where ?? '',
      message,
      detail: error instanceof Error ? (error.stack ?? '') : '',
      device: deviceSummary(navigator.userAgent),
    }),
  }).catch((sendError) => console.warn('Could not record the error', sendError));
}
