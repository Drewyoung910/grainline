export const MIN_LISTING_PACKAGE_VALUE = 0.1;
// Shop defaults allow smaller values. At three decimal places this is the
// first input that rounds to a positive hundredth of a cm and a whole gram.
export const MIN_SHOP_PACKAGE_VALUE = 0.002;
export const MAX_LISTING_PACKAGE_DIMENSION_IN = 240;
export const MAX_LISTING_PACKAGE_WEIGHT_LB = 500;

const INCHES_TO_CENTIMETERS = 2.54;
const POUNDS_TO_GRAMS = 453.59237;
const LISTING_INPUT = { minimum: MIN_LISTING_PACKAGE_VALUE, decimal: /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/ };
const SHOP_INPUT = { minimum: MIN_SHOP_PACKAGE_VALUE, decimal: /^(?:\d+(?:\.\d+)?|\.\d+)$/ };
type PackageInputRules = { minimum: number; decimal: RegExp };

type ParsedOptionalNumber =
  | { ok: true; value: number | null }
  | { ok: false; error: string };

export type ListingPackageStorageValues = Readonly<{
  packagedLengthCm: number | null;
  packagedWidthCm: number | null;
  packagedHeightCm: number | null;
  packagedWeightGrams: number | null;
}>;

export type ListingPackageInputResult =
  | { ok: true; value: ListingPackageStorageValues }
  | { ok: false; error: string };

function parseOptionalPackageNumber(
  value: unknown,
  label: string,
  unit: string,
  max: number,
  { minimum, decimal }: PackageInputRules,
): ParsedOptionalNumber {
  if (value != null && typeof value !== "number" && typeof value !== "string") {
    return { ok: false, error: `${label} must be a finite number.` };
  }
  const raw = typeof value === "number"
    ? String(value)
    : typeof value === "string"
      ? value.trim()
      : "";
  if (raw === "") return { ok: true, value: null };
  if (!decimal.test(raw)) {
    return { ok: false, error: `${label} must be a finite number.` };
  }

  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) {
    return { ok: false, error: `${label} must be a finite number.` };
  }
  if (parsed < minimum || parsed > max) {
    return {
      ok: false,
      error: `${label} must be between ${minimum} and ${max} ${unit}.`,
    };
  }
  return { ok: true, value: parsed };
}

function inchesToCentimeters(value: number | null): number | null {
  if (value === null) return null;
  return Math.round((value * INCHES_TO_CENTIMETERS + Number.EPSILON) * 100) / 100;
}

function poundsToGrams(value: number | null): number | null {
  if (value === null) return null;
  return Math.round(value * POUNDS_TO_GRAMS);
}

type PackageFields = Readonly<{
  lengthIn: unknown;
  widthIn: unknown;
  heightIn: unknown;
  weightLb: unknown;
}>;

export function parseListingPackageInput(input: PackageFields): ListingPackageInputResult {
  return parsePackage(input, LISTING_INPUT);
}

export function parseShopPackageInput(input: PackageFields): ListingPackageInputResult {
  return parsePackage(input, SHOP_INPUT);
}

function parsePackage(input: PackageFields, rules: PackageInputRules): ListingPackageInputResult {
  const length = parseOptionalPackageNumber(
    input.lengthIn,
    "Package length",
    "inches",
    MAX_LISTING_PACKAGE_DIMENSION_IN,
    rules,
  );
  if (!length.ok) return length;
  const width = parseOptionalPackageNumber(
    input.widthIn,
    "Package width",
    "inches",
    MAX_LISTING_PACKAGE_DIMENSION_IN,
    rules,
  );
  if (!width.ok) return width;
  const height = parseOptionalPackageNumber(
    input.heightIn,
    "Package height",
    "inches",
    MAX_LISTING_PACKAGE_DIMENSION_IN,
    rules,
  );
  if (!height.ok) return height;
  const weight = parseOptionalPackageNumber(
    input.weightLb,
    "Package weight",
    "pounds",
    MAX_LISTING_PACKAGE_WEIGHT_LB,
    rules,
  );
  if (!weight.ok) return weight;

  return {
    ok: true,
    value: {
      packagedLengthCm: inchesToCentimeters(length.value),
      packagedWidthCm: inchesToCentimeters(width.value),
      packagedHeightCm: inchesToCentimeters(height.value),
      packagedWeightGrams: poundsToGrams(weight.value),
    },
  };
}

// Use the shortest imperial value that re-encodes to the stored metric
// measurement. Three decimal places suffice for 0.01 cm and whole grams.
function editValue(value: number | null | undefined, factor: number, convert: (raw: number) => number | null) {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return null;
  for (const scale of [1, 10, 100]) {
    const candidate = Math.round(value / factor * scale) / scale;
    if (convert(candidate) === value) return candidate;
  }
  return Math.round(value / factor * 1000) / 1000;
}

export function storedPackageDimensionCmToIn(value: number | null | undefined): number | null {
  return editValue(value, INCHES_TO_CENTIMETERS, inchesToCentimeters);
}

export function storedPackageWeightGramsToLb(value: number | null | undefined): number | null {
  return editValue(value, POUNDS_TO_GRAMS, poundsToGrams);
}

// A saved size can be reused only if the listing fields reproduce it exactly.
// Blank dimensions still inherit shop defaults and cannot describe a box here.
export function savedPackageSize(source: Omit<ListingPackageStorageValues, "packagedWeightGrams">) {
  const lengthIn = storedPackageDimensionCmToIn(source.packagedLengthCm);
  const widthIn = storedPackageDimensionCmToIn(source.packagedWidthCm);
  const heightIn = storedPackageDimensionCmToIn(source.packagedHeightCm);
  if (lengthIn === null || widthIn === null || heightIn === null) return null;
  const size = { lengthIn, widthIn, heightIn };
  const parsed = parseListingPackageInput({ ...size, weightLb: null });
  return parsed.ok
    && parsed.value.packagedLengthCm === source.packagedLengthCm
    && parsed.value.packagedWidthCm === source.packagedWidthCm
    && parsed.value.packagedHeightCm === source.packagedHeightCm
    ? size : null;
}
