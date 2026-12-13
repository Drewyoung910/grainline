"use client";

import { useState } from "react";
import { setAnalyticsChoice, useAnalyticsChoice, useSavedAnalyticsPermission } from "@/lib/analyticsPreference";

const STATUS = {
  loading: "Checking the status of optional page counts…",
  on: "On for this browser.",
  off: "Off for this browser.",
  disabled: "Optional page counts are off.",
  gpc: "Optional page counts are off because Global Privacy Control is active.",
  unavailable: "Optional page counts are off in this tab because we could not verify your browser preference.",
};

export default function AnalyticsPreference() {
  const choice = useAnalyticsChoice();
  const savedPermission = useSavedAnalyticsPermission();
  const enabled = choice === "on" || choice === "off";
  const [error, setError] = useState("");
  const [cleared, setCleared] = useState(false);
  function change(allow: boolean) {
    const saved = setAnalyticsChoice(allow);
    setCleared(!allow && saved);
    setError(saved ? "" : allow
      ? "Could not save permission. Optional page counts are off."
      : "Could not clear permission. To remove it for other tabs and future visits, clear site data for Grainline in this browser.");
  }

  return (
    <div id="analytics-choice" className="my-4 scroll-mt-28 text-sm">
      {enabled && (
        <p className="mb-2">
          Optional Vercel page counts apply to future visits in this browser. Your choice
          does not affect checkout, fraud prevention, error reporting or our own listing counts.
        </p>
      )}
      <p role="status">
        {STATUS[choice]}{cleared && !savedPermission && !enabled ? " Saved permission cleared." : ""}
      </p>
      {(enabled || savedPermission) && (
        <button type="button" className="btn btn-secondary mt-2 print:hidden" onClick={() => change(choice === "off")}>
          {choice === "on" ? "Turn off page counts" : choice === "off" ? "Allow page counts" : "Clear saved permission"}
        </button>
      )}
      {error && <p role="alert" className="mt-2 text-sm text-red-800">{error}</p>}
    </div>
  );
}
