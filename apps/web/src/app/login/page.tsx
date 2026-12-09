import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Logo } from "@/components/logo";
import { Skeleton } from "@/components/skeleton";
import { cardClass } from "@/components/ui";
import { publicEnv } from "@/lib/env";
import { safeNextPath } from "@/lib/safe-redirect";
import { LoginForm } from "./login-form";

export const metadata: Metadata = { title: "Sign in" };

const LINK_ERRORS: Record<string, string> = {
  link: "That sign-in link didn't work. It may have expired, been used already, or been opened in a different browser. Request a new one below.",
  github: "GitHub sign-in didn't finish. Please try again.",
};

export default function LoginPage({ searchParams }: PageProps<"/login">) {
  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-6 px-6 py-16">
      <Link href="/" className="self-start">
        <Logo />
      </Link>
      <div className={`${cardClass} space-y-4`}>
        <div className="space-y-1">
          <h1 className="text-xl font-semibold">Sign in to CiteDesk</h1>
          <p className="text-sm text-zinc-600">We&apos;ll email you a sign-in link. No password needed.</p>
        </div>
        {/* The form depends on the URL (?next=...), so it streams in. */}
        <Suspense fallback={<Skeleton className="h-28" />}>
          <LoginFormWithParams searchParams={searchParams} />
        </Suspense>
      </div>
    </main>
  );
}

async function LoginFormWithParams({ searchParams }: Pick<PageProps<"/login">, "searchParams">) {
  const params = await searchParams;
  const next = safeNextPath(typeof params.next === "string" ? params.next : undefined);
  const error = typeof params.error === "string" ? LINK_ERRORS[params.error] : undefined;

  return <LoginForm next={next} linkError={error} githubEnabled={publicEnv.NEXT_PUBLIC_AUTH_GITHUB_ENABLED} />;
}
