"use client";

import { buttonClass } from "@/components/ui";

// Catches unexpected errors in the dashboard, so people see a calm message
// and a retry button instead of a broken page. Details stay in server logs.
export default function DashboardError({ reset }: { error: Error; reset: () => void }) {
  return (
    <div role="alert" className="mx-auto max-w-md space-y-4 py-16 text-center">
      <h1 className="text-2xl font-semibold">Something went wrong</h1>
      <p className="text-zinc-600">This part of the page didn&apos;t load. Please try again.</p>
      <button type="button" onClick={reset} className={buttonClass("secondary")}>
        Try again
      </button>
    </div>
  );
}
