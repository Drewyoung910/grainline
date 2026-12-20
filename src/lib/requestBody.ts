import { HTTP_STATUS } from "./httpStatus.ts";

export class RequestBodyTooLargeError extends Error {
  readonly status = HTTP_STATUS.PAYLOAD_TOO_LARGE;
  readonly maxBytes: number;

  constructor(maxBytes: number) {
    super(`Request body exceeds ${maxBytes} bytes`);
    this.name = "RequestBodyTooLargeError";
    this.maxBytes = maxBytes;
  }
}

export class InvalidJsonBodyError extends Error {
  readonly status = HTTP_STATUS.BAD_REQUEST;

  constructor() {
    super("Invalid JSON");
    this.name = "InvalidJsonBodyError";
  }
}

export class MissingContentLengthError extends Error {
  readonly status = HTTP_STATUS.LENGTH_REQUIRED;
  readonly maxBytes: number;

  constructor(maxBytes: number) {
    super("Content-Length header is required");
    this.name = "MissingContentLengthError";
    this.maxBytes = maxBytes;
  }
}

export class InvalidContentLengthError extends Error {
  readonly status = HTTP_STATUS.BAD_REQUEST;

  constructor() {
    super("Invalid Content-Length header");
    this.name = "InvalidContentLengthError";
  }
}

export function isRequestBodyTooLargeError(error: unknown): error is RequestBodyTooLargeError {
  return error instanceof RequestBodyTooLargeError;
}

export function isInvalidJsonBodyError(error: unknown): error is InvalidJsonBodyError {
  return error instanceof InvalidJsonBodyError;
}

export function isMissingContentLengthError(error: unknown): error is MissingContentLengthError {
  return error instanceof MissingContentLengthError;
}

export function isInvalidContentLengthError(error: unknown): error is InvalidContentLengthError {
  return error instanceof InvalidContentLengthError;
}

export function assertContentLengthUnder(request: Request, maxBytes: number): void {
  const contentLength = request.headers.get("content-length");
  if (!contentLength) return;

  const parsedLength = Number.parseInt(contentLength, 10);
  if (Number.isFinite(parsedLength) && parsedLength > maxBytes) {
    throw new RequestBodyTooLargeError(maxBytes);
  }
}

export function assertKnownContentLengthUnder(request: Request, maxBytes: number): void {
  const contentLength = request.headers.get("content-length");
  if (!contentLength) {
    throw new MissingContentLengthError(maxBytes);
  }
  if (!/^\d+$/.test(contentLength)) {
    throw new InvalidContentLengthError();
  }

  const parsedLength = Number.parseInt(contentLength, 10);
  if (parsedLength > maxBytes) {
    throw new RequestBodyTooLargeError(maxBytes);
  }
}

async function readBoundedBytes(request: Request, maxBytes: number): Promise<Uint8Array> {
  assertContentLengthUnder(request, maxBytes);

  if (!request.body) return new Uint8Array();

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    received += value.byteLength;
    if (received > maxBytes) {
      throw new RequestBodyTooLargeError(maxBytes);
    }
    chunks.push(value);
  }

  const body = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return body;
}

export async function readBoundedText(request: Request, maxBytes: number): Promise<string> {
  return new TextDecoder().decode(await readBoundedBytes(request, maxBytes));
}

// Signed webhook bytes must survive decoding unchanged. Reject malformed UTF-8
// and preserve a BOM so it cannot be silently removed before signature/hash use.
export async function readBoundedWebhookText(request: Request, maxBytes: number): Promise<string> {
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(await readBoundedBytes(request, maxBytes));
}

export async function readBoundedJson(request: Request, maxBytes: number): Promise<unknown> {
  return parseJsonBody(await readBoundedText(request, maxBytes));
}

// Some bulk-action endpoints deliberately use a zero-byte request as their
// unfiltered action. Keep that compatibility without allowing malformed JSON
// to become the same unfiltered action.
export async function readBoundedJsonOrEmptyObject(request: Request, maxBytes: number): Promise<unknown> {
  const bytes = await readBoundedBytes(request, maxBytes);
  return bytes.length === 0 ? {} : parseJsonBody(new TextDecoder().decode(bytes));
}

function parseJsonBody(text: string): unknown {
  try {
    // PostgreSQL text cannot hold U+0000. Reject it instead of deleting it:
    // silently turning an invalid identifier into a different valid one would
    // let canonicalization change which row a request targets.
    return JSON.parse(text, (key, value) => {
      if (key.includes("\u0000")) throw new InvalidJsonBodyError();
      if (typeof value === "string" && value.includes("\u0000")) {
        throw new InvalidJsonBodyError();
      }
      return value;
    });
  } catch {
    throw new InvalidJsonBodyError();
  }
}

export async function readOptionalBoundedJson(
  request: Request,
  maxBytes: number,
  fallback: unknown = null,
): Promise<unknown> {
  try {
    return await readBoundedJson(request, maxBytes);
  } catch (error) {
    if (isInvalidJsonBodyError(error)) {
      return fallback;
    }
    throw error;
  }
}
