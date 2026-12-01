import { COMMENTS_TAB_NAME } from '../../site/template.js';
import { isCurrentLineupTab } from './lineup.js';
import { appendRow } from './sheetAppend.js';

export const COMMENTS_PER_HOUR = 60;
const COMMENT_MAXIMUM_LENGTH = 1000;

export function validatedComment(tabName, commentText, currentTabNames) {
  if (!currentTabNames.some((candidate) => candidate === tabName && isCurrentLineupTab(candidate))) {
    throw new Error(`Tab "${tabName}" is no longer a current lineup tab`);
  }
  const trimmedComment = String(commentText).trim();
  if (trimmedComment === '') throw new Error('Comment is empty');
  if (trimmedComment.length > COMMENT_MAXIMUM_LENGTH) throw new Error(`Comment is longer than ${COMMENT_MAXIMUM_LENGTH} characters`);
  return trimmedComment;
}

export async function appendComment(accessToken, spreadsheetId, tabName, trimmedComment, now = new Date()) {
  const row = [now.toISOString(), tabName.replace(/ Lineup$/i, ''), trimmedComment];
  const response = await appendRow(accessToken, spreadsheetId, { tabName: COMMENTS_TAB_NAME, header: ['Submitted', 'Game', 'Comment'] }, row);
  if (!response.ok) throw new Error(`Could not save the comment (${response.status})`);
}
