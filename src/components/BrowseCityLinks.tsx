import Link from "next/link";
import { formatCityState } from "@/lib/locationDisplay";

type City = {
  id: string;
  slug: string;
  name: string;
  state: string;
  parentMetroId: string | null;
};

export default function BrowseCityLinks({ metros }: { metros: readonly City[] }) {
  if (metros.length === 0) return null;

  // Only link cities returned by the catalog. A suburb can qualify on its
  // own even when its parent is inactive or has no available pieces.
  const groups = new Map<string, City[]>();
  for (const city of metros) {
    if (!city.parentMetroId) groups.set(city.id, []);
  }
  const majors = metros.filter((city) => !city.parentMetroId || !groups.has(city.parentMetroId));
  for (const city of metros) {
    if (city.parentMetroId) groups.get(city.parentMetroId)?.push(city);
  }

  return (
    <section className="border-t border-stone-200/70 pt-8">
      <h2 className="text-base font-semibold text-neutral-800 mb-4">Browse by city</h2>
      <div className="space-y-4">
        {majors.map((major) => {
          const subs = groups.get(major.id) ?? [];
          return (
            <div key={major.id}>
              <Link
                href={`/browse/${major.slug}`}
                className="text-sm font-medium text-neutral-900 hover:underline"
              >
                {formatCityState(major.name, major.state)}
              </Link>
              {subs.length > 0 && (
                <div className="flex flex-wrap gap-x-3 gap-y-1 mt-1">
                  {subs.map((sub) => (
                    <Link
                      key={sub.id}
                      href={`/browse/${sub.slug}`}
                      className="text-xs text-neutral-500 hover:underline"
                    >
                      {sub.name}
                    </Link>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
