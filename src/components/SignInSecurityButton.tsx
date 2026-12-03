"use client";

import { useClerk } from "@clerk/nextjs";
import { Shield } from "@/components/icons";

export default function SignInSecurityButton() {
  const { openUserProfile } = useClerk();

  return (
    <button
      type="button"
      className="btn btn-primary mt-4"
      onClick={() => {
        openUserProfile({
          appearance: {
            elements: { rootBox: "cl-rootBox", card: "cl-card" },
            variables: { colorBackground: "#ffffff" },
          },
        });
      }}
    >
      <Shield size={18} />
      Manage sign-in &amp; security
    </button>
  );
}
