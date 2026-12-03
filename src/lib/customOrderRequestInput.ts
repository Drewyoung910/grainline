export const CUSTOM_ORDER_REQUEST_DESCRIPTION_MIN_LENGTH = 20;

export function hasUsefulCustomOrderDescription(value: string): boolean {
  return value.trim().length >= CUSTOM_ORDER_REQUEST_DESCRIPTION_MIN_LENGTH;
}
