import { getSession } from './api.js';

/**
 * Unsaved form state, parked in the browser.
 *
 * Losing a half-filled Company Brain to a stray reload is the kind of thing
 * that makes people stop trusting a tool, so anything long-form keeps a draft
 * here and restores it on the way back in.
 *
 * Two rules hold it together. Drafts are keyed by company, so signing into
 * another tenant on the same browser cannot resurrect someone else's typing.
 * And a successful save clears the draft, because from that moment the server
 * holds the truth — keeping a stale local copy would let it quietly overwrite a
 * change made somewhere else.
 *
 * This is deliberately not a sync mechanism. It is per-browser, invisible to
 * the API, and it never leaves the machine it was typed on.
 */

const key = name => `skylens.draft.${name}.${getSession()?.user?.companyId ?? 'unknown'}`;

export function readDraft(name) {
  try {
    const raw = localStorage.getItem(key(name));
    return raw ? JSON.parse(raw) : null;
  } catch {
    // A private window, a full store, or a half-written value: in every case
    // starting from the saved copy is the safe answer.
    return null;
  }
}

export function writeDraft(name, value) {
  try {
    localStorage.setItem(key(name), JSON.stringify(value));
  } catch {
    /* the form still works; it just will not survive a reload */
  }
}

export function clearDraft(name) {
  try {
    localStorage.removeItem(key(name));
  } catch {
    /* nothing to clean up */
  }
}
