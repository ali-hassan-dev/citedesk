import Link from "next/link";
import { Logo } from "@/components/logo";
import { buttonClass } from "@/components/ui";

const points = [
  "Answers from your own help docs, with a numbered source for every answer.",
  "Says \"I'm not sure\" and offers a person instead of guessing.",
  "Each business sees only its own data, and the database tests prove it.",
];

export default function HomePage() {
  return (
    <main className="mx-auto flex min-h-screen max-w-3xl flex-col justify-center gap-8 px-6 py-16">
      <Logo />
      <div className="space-y-4">
        <h1 className="text-4xl font-semibold tracking-tight">Customer support answers you can check.</h1>
        <p className="text-lg text-zinc-600">
          Upload your help docs and CiteDesk answers your customers on your own website, citing the
          document behind every answer.
        </p>
      </div>
      <ul className="space-y-2 text-zinc-700">
        {points.map((point) => (
          <li key={point} className="flex gap-2">
            <span aria-hidden="true">&#10003;</span>
            {point}
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-3">
        <Link href="/login" className={buttonClass("primary")}>
          Sign in
        </Link>
        <a href="https://github.com/ali-hassan-dev/citedesk" className={buttonClass("secondary")}>
          Source on GitHub
        </a>
      </div>
      <p className="text-sm text-zinc-500">Work in progress: built in public, one stage at a time.</p>
    </main>
  );
}
