/** A grey placeholder shown while a part of the page loads. */
export function Skeleton({ className = "h-24" }: { className?: string }) {
  return <div aria-hidden="true" className={`animate-pulse rounded-lg bg-zinc-200/70 ${className}`} />;
}
