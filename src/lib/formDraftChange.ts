// Widgets that change a form's draft without a native input event (a Remove
// button, reordering photos, a rich-text toolbar) call this so the form
// counts the change: it warns before leaving, and a failed save restores it.
export const FORM_DRAFT_CHANGE_EVENT = "grainline:draft-change";

export function notifyFormDraftChange(fromElement: Element | null | undefined) {
  fromElement?.dispatchEvent(new CustomEvent(FORM_DRAFT_CHANGE_EVENT, { bubbles: true }));
}

type DraftEntries = Array<[string, FormDataEntryValue]>;

function valuesByName(entries: DraftEntries) {
  const byName = new Map<string, string[]>();
  for (const [name, value] of entries) {
    const values = byName.get(name) ?? [];
    values.push(typeof value === "string" ? value : value.name);
    byName.set(name, values);
  }
  return byName;
}

// Field names whose values differ between what was submitted and the draft
// as last edited. A field present in only one of them (an unticked checkbox)
// counts as changed.
export function namesEditedSinceSubmit(submitted: DraftEntries, latest: DraftEntries): Set<string> {
  const before = valuesByName(submitted);
  const after = valuesByName(latest);
  const changed = new Set<string>();
  for (const name of new Set([...before.keys(), ...after.keys()])) {
    const a = before.get(name) ?? [];
    const b = after.get(name) ?? [];
    if (a.length !== b.length || a.some((value, index) => value !== b[index])) changed.add(name);
  }
  return changed;
}
