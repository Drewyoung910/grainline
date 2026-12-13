"use client";

import { useState } from "react";
import { setAnalyticsChoice, useAnalyticsChoice } from "@/lib/analyticsPreference";

const STATUS = {
  loading: "Optional page counts stay off unless you allow them.",
  on: "On for this browser.",
  off: "Off for this browser.",
  disabled: "Off. This version of the site has optional page counts disabled.",
  gpc: "Off because Global Privacy Control is active. You can also clear a previous permission.",
  unavailable: "Off in this tab because we could not verify your browser preference.",
};

export default function AnalyticsPreference() {
  const choice = useAnalyticsChoice();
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
    <div id="analytics-choice" className="my-5 scroll-mt-28 rounded-2xl bg-stone-100 p-5">
      <h3 className="font-semibold">Optional Vercel page counts</h3>
      <p className="mt-2 text-sm">
        Help us understand which public pages people visit. You can change your choice
        here at any time. It applies to future page views in this browser and does
        not affect checkout, fraud prevention, error reporting or our own listing counts.
      </p>
      <p role="status" className="my-3 text-sm font-medium">{STATUS[choice]}{cleared && (choice === "disabled" || choice === "gpc") ? " Saved permission cleared." : ""}</p>
      {choice !== "loading" && (
        <div className="flex flex-wrap gap-2 print:hidden">
          {(choice === "on" || choice === "off") && (
            <button type="button" className="btn btn-secondary" disabled={choice === "on"} onClick={() => change(true)}>
              Allow page counts
            </button>
          )}
          <button type="button" className="btn btn-secondary" disabled={choice === "off"} onClick={() => change(false)}>
            {choice === "on" || choice === "off" ? "Turn off page counts" : "Clear saved permission"}
          </button>
        </div>
      )}
      {error && <p role="alert" className="mt-2 text-sm text-red-800">{error}</p>}
    </div>
  );
}
