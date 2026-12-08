import {
  MAX_LISTING_PACKAGE_DIMENSION_IN,
  MAX_LISTING_PACKAGE_WEIGHT_LB,
  MIN_LISTING_PACKAGE_VALUE,
} from "@/lib/listingPackageInput";

type ListingPackageFieldValues = Readonly<{
  lengthIn?: number | null;
  widthIn?: number | null;
  heightIn?: number | null;
  weightLb?: number | null;
}>;

const inputClass = "w-full rounded-md border border-neutral-200 bg-white px-3 py-2 text-sm";

export default function ListingPackageFields({
  initialValues = {},
}: {
  initialValues?: ListingPackageFieldValues;
}) {
  return (
    <div className="card-section p-4">
      <div className="mb-2 text-sm font-medium text-neutral-700">
        Packaged size &amp; weight (for calculated shipping)
      </div>
      <div className="grid grid-cols-2 gap-3">
        <label className="text-sm">
          <span className="mb-1 block">Length (in)</span>
          <input
            name="pkgLengthIn"
            type="number"
            inputMode="decimal"
            step="any"
            min={MIN_LISTING_PACKAGE_VALUE}
            max={MAX_LISTING_PACKAGE_DIMENSION_IN}
            defaultValue={initialValues.lengthIn ?? ""}
            className={inputClass}
            placeholder="e.g. 24"
          />
        </label>
        <label className="text-sm">
          <span className="mb-1 block">Width (in)</span>
          <input
            name="pkgWidthIn"
            type="number"
            inputMode="decimal"
            step="any"
            min={MIN_LISTING_PACKAGE_VALUE}
            max={MAX_LISTING_PACKAGE_DIMENSION_IN}
            defaultValue={initialValues.widthIn ?? ""}
            className={inputClass}
            placeholder="e.g. 12"
          />
        </label>
        <label className="text-sm">
          <span className="mb-1 block">Height (in)</span>
          <input
            name="pkgHeightIn"
            type="number"
            inputMode="decimal"
            step="any"
            min={MIN_LISTING_PACKAGE_VALUE}
            max={MAX_LISTING_PACKAGE_DIMENSION_IN}
            defaultValue={initialValues.heightIn ?? ""}
            className={inputClass}
            placeholder="e.g. 8"
          />
        </label>
        <label className="text-sm">
          <span className="mb-1 block">Weight (lb)</span>
          <input
            name="pkgWeightLb"
            type="number"
            inputMode="decimal"
            step="any"
            min={MIN_LISTING_PACKAGE_VALUE}
            max={MAX_LISTING_PACKAGE_WEIGHT_LB}
            defaultValue={initialValues.weightLb ?? ""}
            className={inputClass}
            placeholder="e.g. 5.5"
          />
        </label>
      </div>
      <p className="mt-2 text-xs text-neutral-500">
        Enter the ready-to-ship package size and weight in inches and pounds. If left blank,
        your shop&apos;s default package will be used.
      </p>
    </div>
  );
}
