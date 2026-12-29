"use client";

import { useEffect, useRef, useState } from "react";
import type { Source, SourceText } from "@/lib/chat/messages";
import { describePages } from "@/lib/search/results";

export type LoadSource = (source: Source) => Promise<SourceText>;

/** One source, opened: where it is from, and the text the bot read. */
export function SourcePanel({
  source,
  load,
  onClose,
}: {
  source: Source;
  /** Must stay the same function while the panel is open. */
  load: LoadSource;
  onClose: () => void;
}) {
  const [text, setText] = useState<SourceText | null>(null);
  useEffect(() => {
    let current = true;
    load(source)
      .catch((): SourceText => ({ status: "error", message: "The source could not be loaded. Please try again." }))
      .then((result) => {
        if (current) setText(result);
      });
    return () => {
      current = false;
    };
  }, [load, source]);

  // It opens below the answer, which can be out of sight in the small chat window.
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    if (text) panel.current?.scrollIntoView({ block: "nearest" });
  }, [text]);

  const pages = describePages(source.pageStart, source.pageEnd);
  return (
    <aside
      ref={panel}
      aria-label={`Source ${source.number}`}
      data-testid="source-panel"
      className="space-y-2 rounded-lg border border-zinc-300 bg-zinc-50 p-3"
    >
      <div className="flex items-start justify-between gap-3">
        <p className="font-medium text-zinc-900">
          {source.documentName}
          {source.heading ? <span className="font-normal text-zinc-600"> › {source.heading}</span> : null}
          {pages ? <span className="font-normal text-zinc-500"> · {pages}</span> : null}
        </p>
        <button type="button" onClick={onClose} aria-label="Close the source" className="px-1 text-zinc-500 hover:text-zinc-900">
          ×
        </button>
      </div>
      {text === null ? <p className="text-zinc-500">Loading...</p> : null}
      {text?.status === "error" ? <p className="text-red-700">{text.message}</p> : null}
      {text?.status === "gone" ? (
        <p className="text-zinc-600">
          This document was changed or deleted after the answer was written, so the text it used is no longer here.
        </p>
      ) : null}
      {text?.status === "found" ? (
        <>
          <p className="max-h-64 overflow-y-auto whitespace-pre-wrap text-zinc-800">{text.content}</p>
          {text.url ? (
            <a href={text.url} target="_blank" rel="noopener noreferrer nofollow" className="text-zinc-900 underline">
              Open the original page
            </a>
          ) : null}
        </>
      ) : null}
    </aside>
  );
}
