import { Camera } from "@/components/icons";

export default function ListingPhotoPlaceholder({ className = "" }: { className?: string }) {
  return (
    <div className={`flex flex-col items-center justify-center gap-3 bg-gradient-to-br from-amber-50 to-stone-100 px-4 text-center text-neutral-500 ${className}`}>
      <Camera size={32} aria-hidden="true" className="text-[#2C1F1A]/35" />
      <p className="text-sm">Photo unavailable</p>
    </div>
  );
}
