type Option = { label: string };
type Group<O extends Option> = { name: string; options: readonly O[] };
type SavedGroup = { id: string; name: string; options: readonly { id: string; label: string }[] };

/**
 * Carts remember the ids of the options a buyer chose. Give a group and option
 * their saved id back while the names match, so fixing a typo in the title
 * can't turn that choice into "no longer available". A renamed option is a
 * different choice and gets a new id. Each saved id is used at most once.
 */
export function keepSavedOptionIds<O extends Option, G extends Group<O>>(
  groups: readonly G[],
  saved: readonly SavedGroup[],
) {
  const unused = [...saved];
  return groups.map((group) => {
    const at = unused.findIndex((candidate) => candidate.name === group.name);
    if (at < 0) return group;
    const [match] = unused.splice(at, 1);
    const options = [...match.options];
    return {
      ...group,
      id: match.id,
      options: group.options.map((option) => {
        const index = options.findIndex((candidate) => candidate.label === option.label);
        return index < 0 ? option : { ...option, id: options.splice(index, 1)[0].id };
      }),
    };
  });
}
