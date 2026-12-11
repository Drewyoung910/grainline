import { avatarInitials } from "@/lib/avatarInitials";

// What a person or shop shows without a photo: their initials on espresso,
// instead of an empty grey circle that reads as a missing image. Pass the
// size and shape classes (for example "h-8 w-8 text-xs"). Small sizes show a
// single initial.
export default function InitialsAvatar({
  name,
  className = "h-8 w-8 text-xs",
  fallback = "?",
}: {
  name: string | null | undefined;
  className?: string;
  fallback?: string;
}) {
  const tiny = /\b(h-4|h-5|size-4|size-5)\b/u.test(className);
  return (
    <span
      aria-hidden="true"
      className={`inline-flex shrink-0 select-none items-center justify-center rounded-full bg-[#2C1F1A] font-semibold leading-none text-[#FBF8F3] ${className}`}
    >
      {avatarInitials(name, fallback, tiny ? 1 : 2)}
    </span>
  );
}
