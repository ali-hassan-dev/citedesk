/** The CiteDesk wordmark: a speech bubble with a citation mark. */
export function Logo() {
  return (
    <span className="inline-flex items-center gap-2 font-semibold tracking-tight text-zinc-900">
      <svg aria-hidden="true" viewBox="0 0 24 24" className="h-6 w-6" fill="none">
        <path
          d="M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v8a2.5 2.5 0 0 1-2.5 2.5H11l-4.5 4v-4h0A2.5 2.5 0 0 1 4 13.5v-8Z"
          className="fill-zinc-900"
        />
        <text x="12" y="12.5" textAnchor="middle" fontSize="8" fontWeight="700" className="fill-white">
          [1]
        </text>
      </svg>
      CiteDesk
    </span>
  );
}
