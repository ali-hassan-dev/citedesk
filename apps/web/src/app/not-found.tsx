import Link from "next/link";
import { buttonClass } from "@/components/ui";

export default function NotFound() {
  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col items-center justify-center gap-4 px-6 text-center">
      <h1 className="text-2xl font-semibold">Page not found</h1>
      <p className="text-zinc-600">We couldn&apos;t find that page.</p>
      <Link href="/" className={buttonClass("secondary")}>
        Go to the home page
      </Link>
    </main>
  );
}
