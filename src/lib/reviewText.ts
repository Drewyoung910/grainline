import { codePointLength } from "./textLength.ts";

// Review.comment and Review.sellerReply are varchar(2000). Count the text
// we would store because normalization can expand a symbol such as ½ to 1⁄2.
export function reviewTextLengthError(storedText: string | null): string | null {
  if (storedText == null) return null;
  const length = codePointLength(storedText);
  if (length <= 2000) return null;
  return `Some symbols expand when saved. Your text would be ${length.toLocaleString("en-US")} characters. Shorten it to 2,000 or fewer.`;
}
