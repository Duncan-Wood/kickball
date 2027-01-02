import { addCaptain, listCaptains, removeCaptain } from './sheetApi.js';
import { captain } from './state.js';
import { queueEdit } from './status.js';

export async function loadCaptains() {
  captain.captains = null;
  captain.captainsError = null;
  try {
    captain.captains = await listCaptains();
  } catch (error) {
    captain.captainsError = error.message;
  }
  captain.panelStale = true;
  window.fieldView.rerender();
}

function removal(person) {
  return async () => {
    await removeCaptain(person.permissionId);
    captain.captains = (captain.captains ?? []).filter((listed) => listed.permissionId !== person.permissionId);
    captain.panelStale = true;
    return addition(person);
  };
}

function addition(person) {
  return async () => {
    await addCaptain(person.emailAddress);
    captain.captains = await listCaptains();
    captain.panelStale = true;
    return removal(person);
  };
}

export function removeCoCaptain(person) {
  queueEdit(removal(person), `Removed ${person.name || person.emailAddress}`);
}
