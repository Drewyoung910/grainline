"use client";

import { useClerk } from "@clerk/nextjs";
import { Shield } from "@/components/icons";

export default function SignInSecurityButton() {
  const { openUserProfile } = useClerk();

  const handleOpenUserProfile = () => {
    try {
      openUserProfile({
        appearance: {
          elements: { rootBox: "cl-rootBox", card: "cl-card" },
          variables: { colorBackground: "#ffffff" },
        },
      });
    } catch (error) {
      console.warn("[sign-in-security] open user profile failed", error);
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
