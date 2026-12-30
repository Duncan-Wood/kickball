import { reportError } from '../errorLog.js';
import { currentAccessToken } from './sheetApi.js';
import { captain, element } from './state.js';

const STATUS_MILLISECONDS = 3000;
const UNDO_LIMIT = 30;

let statusTimer = null;

export function setStatus(text, { isError = false, sticky = false } = {}) {
  clearTimeout(statusTimer);
  const status = element('captain-status');
  status.textContent = text;
  status.classList.toggle('empty', text === '');
  status.classList.toggle('error', isError);
  if (text !== '' && !isError && !sticky) statusTimer = setTimeout(() => setStatus(''), STATUS_MILLISECONDS);
}

function updateHistoryButton(buttonId, stack, verb) {
  const historyButton = element(buttonId);
  const latest = stack[stack.length - 1];
  historyButton.disabled = latest === undefined || captain.saving || captain.queuedSaves > 0;
  historyButton.title = latest === undefined ? `Nothing to ${verb.toLowerCase()}` : `${verb}: ${latest.label}`;
}

export function updateUndoButton() {
  updateHistoryButton('captain-undo', captain.undoStack, 'Undo');
  updateHistoryButton('captain-redo', captain.redoStack, 'Redo');
}

async function runWhileSaving(startText, work) {
  captain.saving = true;
  setStatus(startText, { sticky: true });
  updateUndoButton();
  try {
    return await work();
  } finally {
    captain.saving = false;
    updateUndoButton();
  }
}

let saveQueue = Promise.resolve();
let queueGeneration = 0;

function rememberUndo(undo, label) {
  if (typeof undo === 'function') captain.undoStack = [...captain.undoStack, { label, run: undo }].slice(-UNDO_LIMIT);
  captain.redoStack = [];
}

async function reloadAfterFailure(error) {
  captain.saving = true;
  updateUndoButton();
  setStatus(error.message, { isError: true });
  try {
    await window.fieldView.reloadLineups(undefined, await currentAccessToken());
  } catch (reloadError) {
    window.fieldView.showMessage('Could not reload the lineup after a failed save, reload the page', reloadError);
  } finally {
    captain.saving = false;
    updateUndoButton();
  }
}

export function queueEdit(work, label) {
  const generation = queueGeneration;
  captain.queuedSaves += 1;
  setStatus('Saving…', { sticky: true });
  updateUndoButton();
  saveQueue = saveQueue.then(async () => {
    if (generation !== queueGeneration) return false;
    try {
      rememberUndo(await work(), label);
      captain.queuedSaves -= 1;
      if (captain.queuedSaves === 0) {
        window.fieldView.changed();
        setStatus(label === undefined ? 'Saved' : `Saved: ${label}`);
      }
      updateUndoButton();
      return true;
    } catch (error) {
      queueGeneration += 1;
      captain.queuedSaves = 0;
      updateUndoButton();
      reportError(error, label);
      await reloadAfterFailure(error);
      return false;
    }
  });
  return saveQueue;
}

function runPrepared(prepare) {
  return async () => {
    const edit = prepare();
    window.fieldView.rerender();
    await edit.commit();
    return runPrepared(edit.reverse);
  };
}

export function queueLocalEdit(prepare, label) {
  let edit;
  try {
    edit = prepare();
  } catch (error) {
    setStatus(error.message, { isError: true });
    return Promise.resolve(false);
  }
  window.fieldView.rerender();
  return queueEdit(async () => {
    await edit.commit();
    return runPrepared(edit.reverse);
  }, label);
}

export function autosave(work, label) {
  return queueEdit(async () => {
    const undo = await work();
    captain.panelStale = false;
    return undo;
  }, label);
}

export function saveEdit(work, label) {
  captain.saving = true;
  updateUndoButton();
  saveQueue = saveQueue.then(async () => {
    try {
      await runWhileSaving('Saving…', async () => {
        rememberUndo(await work(), label);
        window.fieldView.changed();
        setStatus(label === undefined ? 'Saved' : `Saved: ${label}`);
      });
      return true;
    } catch (error) {
      reportError(error, label);
      window.fieldView.rerender();
      setStatus(error.message, { isError: true });
      return false;
    }
  });
  return saveQueue;
}

async function stepThroughHistory(fromKey, toKey, startText, doneText) {
  const entry = captain[fromKey][captain[fromKey].length - 1];
  if (entry === undefined || captain.saving || captain.queuedSaves > 0) return;
  captain[fromKey] = captain[fromKey].slice(0, -1);
  try {
    await runWhileSaving(startText, async () => {
      const reverse = await entry.run();
      if (typeof reverse !== 'function') throw new Error(`"${entry.label}" did not return a way to reverse it`);
      captain[toKey] = [...captain[toKey], { label: entry.label, run: reverse }].slice(-UNDO_LIMIT);
      window.fieldView.changed();
      setStatus(`${doneText}: ${entry.label}`);
    });
  } catch (error) {
    reportError(error, `${doneText}: ${entry.label}`);
    await reloadAfterFailure(error);
  }
}

export function undoLatest() {
  return stepThroughHistory('undoStack', 'redoStack', 'Undoing…', 'Undone');
}

export function redoLatest() {
  return stepThroughHistory('redoStack', 'undoStack', 'Redoing…', 'Redone');
}
