"use client";

import { useClerk } from "@clerk/nextjs";
import { Shield } from "@/components/icons";
import { useToast } from "@/components/Toast";

export default function SignInSecurityButton() {
  const { openUserProfile } = useClerk();
  const { toast } = useToast();

  const handleOpenUserProfile = () => {
    try {
      openUserProfile({
        // Open straight on Clerk's Security page (password, two-step
        // verification, active devices) instead of the Profile page.
        __experimental_startPath: "/security",
        appearance: {
          elements: { rootBox: "cl-rootBox", card: "cl-card" },
          variables: { colorBackground: "#ffffff" },
        },
      });
    } catch (error) {
      console.warn("[sign-in-security] open user profile failed", error);
      toast("Couldn’t open sign-in & security. Please try again.", "error");
    }
  };

  return (
    <button
      type="button"
      className="btn btn-primary mt-4"
      onClick={handleOpenUserProfile}
    >
      <Shield size={18} />
      Manage sign-in &amp; security
    </button>
  );
}
