import Link from "next/link";
import { Suspense } from "react";
import { Logo } from "@/components/logo";
import { buttonClass } from "@/components/ui";
import { getCurrentUser } from "@/lib/auth/session";

// The frame around every dashboard page. It doesn't read the session itself,
// so it loads instantly; only the "signed in as" text waits for the session.
export default function DashboardLayout({ children }: LayoutProps<"/app">) {
  return (
    <div className="min-h-screen">
      <header className="border-b border-zinc-200 bg-white">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-4 px-4 py-3">
          <Link href="/app" aria-label="CiteDesk: your workspaces">
            <Logo />
          </Link>
          <div className="flex items-center gap-3">
            <Suspense fallback={null}>
              <SignedInAs />
            </Suspense>
            <form action="/auth/signout" method="post">
              <button type="submit" className={buttonClass("ghost", "px-3")}>
                Sign out
              </button>
            </form>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-5xl px-4 py-8">{children}</main>
    </div>
  );
}

async function SignedInAs() {
  const user = await getCurrentUser();
  if (!user) return null;
  return <span className="hidden text-sm text-zinc-600 sm:inline">{user.email}</span>;
}
