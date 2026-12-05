export const CUSTOM_ORDER_REQUEST_DESCRIPTION_MIN_LENGTH = 20;

export function hasUsefulCustomOrderDescription(value: string): boolean {
  return value.trim().length >= CUSTOM_ORDER_REQUEST_DESCRIPTION_MIN_LENGTH;
}

// Commission Room requests use the same bar as direct custom-order requests:
// a short title and at least a sentence of description.
export const COMMISSION_TITLE_MIN_LENGTH = 5;
export const COMMISSION_DESCRIPTION_MIN_LENGTH = CUSTOM_ORDER_REQUEST_DESCRIPTION_MIN_LENGTH;
