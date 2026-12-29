"use client";

import { useState } from "react";
import { buttonClass, inputClass } from "./ui";

/** Text to copy, with a button that does it. */
export function CopyField({ id, label, value, button }: { id: string; label: string; value: string; button: string }) {
  const [copied, setCopied] = useState(false);

  return (
    <div className="flex flex-wrap items-center gap-2">
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <input
        id={id}
        readOnly
        value={value}
        onFocus={(event) => event.currentTarget.select()}
        className={`${inputClass} min-w-0 flex-1 font-mono text-xs`}
      />
      <button
        type="button"
        className={buttonClass("secondary")}
        onClick={async () => {
          await navigator.clipboard.writeText(value);
          setCopied(true);
        }}
      >
        {copied ? "Copied" : button}
      </button>
    </div>
  );
}
