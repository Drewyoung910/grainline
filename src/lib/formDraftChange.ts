// Widgets that change a form's draft without a native input event (a Remove
// button, reordering photos, a rich-text toolbar) call this so the form
// counts the change: it warns before leaving, and a failed save restores it.
export const FORM_DRAFT_CHANGE_EVENT = "grainline:draft-change";

export function notifyFormDraftChange(fromElement: Element | null | undefined) {
  fromElement?.dispatchEvent(new CustomEvent(FORM_DRAFT_CHANGE_EVENT, { bubbles: true }));
}
