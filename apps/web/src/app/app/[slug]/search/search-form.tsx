"use client";

import { startTransition, useActionState, useLayoutEffect } from "react";
import { SubmitButton } from "@/components/submit-button";
import { inputClass, labelClass } from "@/components/ui";
import { type SearchResult, describePages, parseSnippet, scoreLabels } from "@/lib/search/results";
import { MAX_SEARCH_CHARACTERS } from "@/lib/validation";
import { type SearchState, searchSections } from "./actions";

const IDLE: SearchState = { status: "idle", query: "" };

/** Runs a search. Without form data it clears the results and keeps the question. */
async function searchOrClear(previous: SearchState, formData: FormData | null): Promise<SearchState> {
  return formData ? searchSections(previous, formData) : { status: "idle", query: previous.query };
}

export function SearchForm({ workspaceId }: { workspaceId: string }) {
  const [state, dispatch] = useActionState(searchOrClear, IDLE);

  // Next.js hides a page you leave instead of closing it, so its results
  // would still be there when you come back, even from a document deleted in
  // the meantime. Clear them on the way out. React runs these one after
  // another, so a search that is still running is cleared too.
  useLayoutEffect(() => () => startTransition(() => dispatch(null)), [dispatch]);

  return (
    <div className="space-y-6">
      <form action={dispatch} className="space-y-2" role="search">
        <input type="hidden" name="workspaceId" value={workspaceId} />
        <label htmlFor="search-query" className={labelClass}>
          Question
        </label>
        <div className="flex flex-wrap gap-2">
          <input
            id="search-query"
            name="query"
            type="search"
            required
            maxLength={MAX_SEARCH_CHARACTERS}
            defaultValue={state.query}
            key={state.query}
            placeholder="How long does shipping take?"
            className={`${inputClass} min-w-0 flex-1`}
          />
          <SubmitButton pendingText="Searching...">Search</SubmitButton>
        </div>
      </form>

      <div aria-live="polite" className="space-y-3">
        {state.status === "error" ? (
          <p role="alert" className="text-sm text-red-700">
            {state.message}
          </p>
        ) : null}
        {state.status === "done" ? <Results state={state} /> : null}
      </div>
    </div>
  );
}

function Results({ state }: { state: Extract<SearchState, { status: "done" }> }) {
  return (
    <>
      {state.keywordsOnly ? (
        <p className="text-sm text-amber-800" data-testid="keywords-only">
          Meaning search is unavailable right now, so these results match keywords only.
        </p>
      ) : null}
      <h3 className="text-sm font-medium text-zinc-700">
        {state.results.length === 0
          ? "No sections match. Check that your documents are Ready, or ask in other words."
          : `Top ${state.results.length} ${state.results.length === 1 ? "section" : "sections"}`}
      </h3>
      <ol className="space-y-3">
        {state.results.map((result, index) => (
          <ResultItem key={result.id} result={result} position={index + 1} />
        ))}
      </ol>
    </>
  );
}

function ResultItem({ result, position }: { result: SearchResult; position: number }) {
  const pages = describePages(result.pageStart, result.pageEnd);
  return (
    <li data-testid="search-result" className="space-y-2 rounded-lg border border-zinc-200 bg-white p-4">
      <p className="text-sm font-medium">
        <span className="text-zinc-500">{position}. </span>
        {result.documentName}
        {result.heading ? <span className="text-zinc-600"> › {result.heading}</span> : null}
        {pages ? <span className="text-zinc-500"> · {pages}</span> : null}
      </p>
      <p className="text-sm text-zinc-800" data-testid="search-snippet">
        {parseSnippet(result.snippet).map((part, key) =>
          part.match ? (
            <mark key={key} className="rounded bg-amber-100 px-0.5 text-zinc-900">
              {part.text}
            </mark>
          ) : (
            <span key={key}>{part.text}</span>
          ),
        )}
      </p>
      <p className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-zinc-500" data-testid="search-scores">
        {scoreLabels(result).map((label) => (
          <span key={label}>{label}</span>
        ))}
      </p>
    </li>
  );
}
