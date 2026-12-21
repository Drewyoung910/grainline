export function codePointLength(value: string): number {
  let length = 0;
  for (const _character of value) length += 1;
  return length;
}

export function isTextWithinCodePointRange(
  value: unknown,
  minimum: number,
  maximum: number,
): value is string {
  if (typeof value !== "string") return false;
  const length = codePointLength(value);
  return length >= minimum && length <= maximum;
}

// Compute the cut point on the server so hydration cannot split the same
// visible character differently in browsers with another Unicode data set.
export function graphemePreviewEnd(text: string, limit: number): number {
  if (text.length <= limit) return text.length;
  let count = 0;
  for (const { index } of new Intl.Segmenter("en", { granularity: "grapheme" }).segment(text)) {
    if (count++ >= limit) return index;
  }
  return text.length;
}
