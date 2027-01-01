import { codePointLength } from "./textLength.ts";
import { CATEGORY_LABELS } from "./categories.ts";
import {
  listingCategoryInput,
  listingDimensions,
  listingInventoryInput,
  listingTagsInput,
  listingTextInput,
} from "./listingFormInput.ts";
import { parseListingMaterials } from "./listingMaterials.ts";
import { parseListingPackageInput } from "./listingPackageInput.ts";
import {
  parseListingFulfillmentDays,
  listingProcessingWindowError,
} from "./listingFulfillmentDays.ts";
import { parseMoneyInputToCents } from "./money.ts";
import { listingPriceMaxError } from "./listingPrice.ts";
import { DEFAULT_MAX_TAGS, normalizeTag } from "./tags.ts";

export const columns = [
  "row_key",
  "title",
  "price_usd",
  "listing_type",
  "stock_quantity",
  "ships_within_days",
  "processing_min_days",
  "processing_max_days",
  "description",
  "category",
  "materials",
  "tags",
  "meta_description",
  "length_in",
  "width_in",
  "height_in",
  "package_length_in",
  "package_width_in",
  "package_height_in",
  "package_weight_lb",
] as const;
export const maxBytes = 2 * 1024 * 1024;
const maxRows = 1000;
const maxFieldCharacters = 8192;
export class SheetError extends Error {}

function records(input: ArrayBuffer) {
  if (input.byteLength > maxBytes)
    throw new SheetError("Split the file into parts of 2 MiB or less.");
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(input);
  } catch {
    throw new SheetError("Export as a UTF-8 CSV and try again.");
  }
  if (text.includes("\0")) throw new SheetError("Export as a UTF-8 comma-separated file.");
  const rows: { line: number; cells: string[] }[] = [];
  let cells: string[] = [],
    value = "",
    line = 1,
    start = 1,
    quoted = false,
    closed = false;
  function pushCell() {
    // Stop a single long cell from flooding a row preview or its tag and material parsers.
    if (value.length > maxFieldCharacters && codePointLength(value) > maxFieldCharacters) {
      throw new SheetError("Shorten the field in the row starting on line " + start + " to 8,192 characters or fewer.");
    }
    // Remember one extra column to report a mismatch without growing a sparse array.
    if (cells.length <= columns.length) cells.push(value);
    value = "";
    closed = false;
  }
  function pushRow() {
    if (value || cells.length || closed) {
      pushCell();
      if (rows.length > maxRows)
        throw new SheetError("Split the file into parts with up to " + maxRows + " listings.");
      rows.push({ line: start, cells });
      cells = [];
    }
    start = ++line;
  }
  for (let i = 0; i < text.length; i++) {
    let c = text[i];
    if (c === "\r") {
      if (text[i + 1] === "\n") i++;
      c = "\n";
    }
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          value += '"';
          i++;
        } else {
          quoted = false;
          closed = true;
        }
      } else {
        if (c === "\n") line++;
        value += c;
      }
    } else if (c === ",") pushCell();
    else if (c === "\n") pushRow();
    else if (closed) throw new SheetError("Unexpected text after a closing quote on line " + line + ".");
    else if (c === '"') {
      if (value) throw new SheetError("Unexpected quote on line " + line + ".");
      quoted = true;
    } else value += c;
  }
  if (quoted) throw new SheetError("Unclosed quoted field in the row starting on line " + start + ".");
  pushRow();
  return rows;
}

type Column = (typeof columns)[number];
type Row = Record<Column, string>;

// People write "In stock" or "Made to order", as the site does.
function plainListingType(value: string) {
  const words = value.trim().toLowerCase().replace(/[\s_-]+/g, " ");
  if (words === "in stock" || words === "ready made") return "IN_STOCK";
  if (words === "made to order") return "MADE_TO_ORDER";
  return value;
}

function checkRow(row: Row, line: number, firstTitleLine: Map<string, number>) {
  const errors: string[] = [];
  const notes: string[] = [];
  const form = new FormData();
  function check<T>(label: string, result: { ok: true; value: T } | { ok: false; error: string }) {
    if (result.ok) return result.value;
    errors.push(label + " — " + result.error);
  }
  const textFields = [
    ["title", "title", 100], ["description", "description", 2000], ["meta_description", "metaDescription", 160],
  ] as const;
  for (const [key, target, max] of textFields) {
    if (row[key].length > max) errors.push(key + " — Use at most " + max + " characters.");
    else form.set(target, row[key]);
  }
  const text = listingTextInput(form);
  let title = text.ok ? text.value.title : undefined;
  if (!text.ok) {
    // The editor reports its first error. Check each in-bounds cell separately
    // so one value that expands on save cannot hide another field's error.
    for (const [key, target] of textFields) {
      if (!form.has(target)) continue;
      const field = new FormData();
      field.set(target, row[key]);
      const value = check(key, listingTextInput(field));
      if (key === "title") title = value?.title;
    }
  }
  if (form.has("title")) {
    if (title === "") errors.push("Enter a title.");
    if (title) {
      if (title !== row.title) notes.push(`The listing form would use “${title}” as the title.`);
      const first = firstTitleLine.get(title);
      if (first === undefined) firstTitleLine.set(title, line);
      else notes.push(`Same title as line ${first}. Check that buyers can tell these pieces apart.`);
    }
    if (text.ok && form.has("description") && !text.value.description) notes.push("A blank description may require manual review.");
  }
  const cents = Number.isFinite(Number(row.price_usd)) ? parseMoneyInputToCents(row.price_usd) : null;
  if (!/^(?:\d+(?:\.\d{1,2})?|\.\d{1,2})$/.test(row.price_usd) || cents === null || cents <= 0) {
    errors.push("price_usd — Enter a positive USD amount such as 48.50.");
  } else {
    const error = listingPriceMaxError(cents);
    if (error) errors.push(error);
  }
  const listingType = plainListingType(row.listing_type);
  form.set("listingType", listingType);
  form.set("stockQuantity", row.stock_quantity);
  check("Inventory", listingInventoryInput(form));
  if (listingType === "IN_STOCK") {
    if (row.processing_min_days || row.processing_max_days) errors.push("Leave processing days blank for in-stock listings.");
    check("ships_within_days", parseListingFulfillmentDays(row.ships_within_days, "Ships-within time"));
  } else if (listingType === "MADE_TO_ORDER") {
    if (row.stock_quantity || row.ships_within_days) errors.push("Leave stock and ships_within_days blank for made-to-order listings.");
    const min = check("processing_min_days", parseListingFulfillmentDays(row.processing_min_days, "Minimum processing time"));
    const max = check("processing_max_days", parseListingFulfillmentDays(row.processing_max_days, "Maximum processing time"));
    if (min !== undefined && max !== undefined) {
      const warning = listingProcessingWindowError(min, max);
      if (warning) errors.push(warning);
    }
  }
  const label = Object.entries(CATEGORY_LABELS).find(([, v]) => v.toLowerCase() === row.category.toLowerCase());
  form.set("category", label?.[0] ?? row.category);
  check("Category", listingCategoryInput(form));
  check("Materials", parseListingMaterials(row.materials));
  const tags = row.tags ? row.tags.split(",", DEFAULT_MAX_TAGS + 1).map(tag => tag.trim()) : [];
  form.set("tagsJson", JSON.stringify(tags));
  check("Tags", listingTagsInput(form));
  if (tags.length <= DEFAULT_MAX_TAGS) {
    const seen = new Map<string, number>();
    tags.forEach((original, i) => {
      const tag = normalizeTag(original);
      const duplicate = seen.get(tag);
      if (tag && !duplicate) seen.set(tag, i + 1);
      if (tag !== original || !tag || duplicate) {
        const reason = duplicate ? " (duplicates tag " + duplicate + ")" : "";
        notes.push(`Tag ${i + 1} “${original}” → ${tag || "(empty)"}${reason}`);
      }
    });
  }
  form.set("productLengthIn", row.length_in);
  form.set("productWidthIn", row.width_in);
  form.set("productHeightIn", row.height_in);
  check("Product size", listingDimensions(form));
  check("Package", parseListingPackageInput({
    lengthIn: row.package_length_in, widthIn: row.package_width_in,
    heightIn: row.package_height_in, weightLb: row.package_weight_lb,
  }));
  return { errors, notes };
}

export type ListingCsvText = Readonly<{
  title: string;
  price: string;
  description: string;
  materials: string;
  metaDescription: string;
}>;

export type ListingCsvSelection = (text: ListingCsvText, line: number) => void;

export function previewListings(input: ArrayBuffer, forNewListing = false) {
  const [header, ...rows] = records(input);
  if (!header || !rows.length) throw new SheetError("Include the column headings and at least one listing.");
  if (header.cells.length > columns.length) throw new SheetError("Too many columns. Use the template headings.");
  const keys = header.cells.map((cell, i) => {
    const key = columns.find(name => name === cell.trim());
    if (!key) throw new SheetError("Unknown heading in column " + (i + 1) + ". Use the template headings.");
    return key;
  });
  if (new Set(keys).size !== keys.length) throw new SheetError("A column heading occurs twice.");
  for (const key of ["title", "listing_type", "price_usd"] as const) {
    if (!keys.includes(key)) throw new SheetError("Missing column " + key + ".");
  }
  const counts = new Map<string, number>();
  const firstTitleLine = new Map<string, number>();
  const results = rows.map(({ line, cells }): {
    line: number; key: string; title: string; price: string;
    errors: string[]; notes: string[]; text?: ListingCsvText;
  } => {
    if (cells.length !== keys.length) {
      return { line, key: "", title: "", price: "", errors: ["Expected " + keys.length + " columns. Check commas and quotes."], notes: [] };
    }
    const row = Object.fromEntries(columns.map(k => [k, ""])) as Row;
    keys.forEach((key, i) => { row[key] = cells[i].trim(); });
    if (row.row_key) counts.set(row.row_key, (counts.get(row.row_key) ?? 0) + 1);
    const checks = checkRow(row, line, firstTitleLine);
    const preview = { line, key: row.row_key, title: row.title, price: row.price_usd, ...checks };
    if (!forNewListing || checks.errors.length) return preview;
    const text = {
      title: row.title,
      price: row.price_usd,
      description: row.description,
      materials: row.materials,
      metaDescription: row.meta_description,
    };
    return { ...preview, text };
  });
  for (const row of results) {
    if ((counts.get(row.key) ?? 0) > 1) {
      row.errors.push("Use a different row_key for each listing.");
      delete row.text;
    }
  }
  return results;
}
