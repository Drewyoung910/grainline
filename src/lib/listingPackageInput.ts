export const MIN_LISTING_PACKAGE_VALUE = 0.1;
export const MAX_LISTING_PACKAGE_DIMENSION_IN = 240;
export const MAX_LISTING_PACKAGE_WEIGHT_LB = 500;

const INCHES_TO_CENTIMETERS = 2.54;
const POUNDS_TO_GRAMS = 453.59237;
const DECIMAL_INPUT = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;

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
): ParsedOptionalNumber {
  const raw = typeof value === "number"
    ? String(value)
    : typeof value === "string"
      ? value.trim()
      : "";
  if (raw === "") return { ok: true, value: null };
  if (!DECIMAL_INPUT.test(raw)) {
    return { ok: false, error: `${label} must be a finite number.` };
  }

  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) {
    return { ok: false, error: `${label} must be a finite number.` };
  }
  if (parsed < MIN_LISTING_PACKAGE_VALUE || parsed > max) {
    return {
      ok: false,
      error: `${label} must be between ${MIN_LISTING_PACKAGE_VALUE} and ${max} ${unit}.`,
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

export function parseListingPackageInput(input: Readonly<{
  lengthIn: unknown;
  widthIn: unknown;
  heightIn: unknown;
  weightLb: unknown;
}>): ListingPackageInputResult {
  const length = parseOptionalPackageNumber(
    input.lengthIn,
    "Package length",
    "inches",
    MAX_LISTING_PACKAGE_DIMENSION_IN,
  );
  if (!length.ok) return length;
  const width = parseOptionalPackageNumber(
    input.widthIn,
    "Package width",
    "inches",
    MAX_LISTING_PACKAGE_DIMENSION_IN,
  );
  if (!width.ok) return width;
  const height = parseOptionalPackageNumber(
    input.heightIn,
    "Package height",
    "inches",
    MAX_LISTING_PACKAGE_DIMENSION_IN,
  );
  if (!height.ok) return height;
  const weight = parseOptionalPackageNumber(
    input.weightLb,
    "Package weight",
    "pounds",
    MAX_LISTING_PACKAGE_WEIGHT_LB,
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

export function storedPackageDimensionCmToIn(value: number | null | undefined): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return null;
  return Math.round((value / INCHES_TO_CENTIMETERS + Number.EPSILON) * 10) / 10;
}

export function storedPackageWeightGramsToLb(value: number | null | undefined): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return null;
  return Math.round((value / POUNDS_TO_GRAMS + Number.EPSILON) * 10) / 10;
}
