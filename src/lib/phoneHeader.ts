/**
 * What the phone header (PhoneHeaderFrame) shares with the page below it. Only
 * used below lg.
 */
export const phoneHeader: {
  /** The bar that travels under the header on this page (PhoneHeaderBar). */
  bar: HTMLElement | null;
  /** Line the bar up again, for example once it has been added. */
  update: () => void;
  /** Keep the header and its bar on screen while the page moves itself to a
   *  section, for example after a tap on a shop tab. */
  glide: () => void;
} = { bar: null, update: () => {}, glide: () => {} };
