"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

export function WorkspaceNav({ slug, showWidget }: { slug: string; showWidget: boolean }) {
  const pathname = usePathname();
  const links = [
    { href: `/app/${slug}`, label: "Overview" },
    { href: `/app/${slug}/documents`, label: "Documents" },
    { href: `/app/${slug}/search`, label: "Search" },
    { href: `/app/${slug}/playground`, label: "Playground" },
    ...(showWidget ? [{ href: `/app/${slug}/widget`, label: "Widget" }] : []),
    { href: `/app/${slug}/settings/members`, label: "Members" },
  ];

  return (
    <nav aria-label="Workspace" className="flex flex-wrap gap-1">
      {links.map((link) => {
        // An open chat has its own address below the Playground's.
        const current = pathname === link.href || (link.label === "Playground" && pathname.startsWith(`${link.href}/`));
        return (
          <Link
            key={link.href}
            href={link.href}
            aria-current={current ? "page" : undefined}
            className={`rounded-md px-3 py-1.5 text-sm font-medium ${
              current ? "bg-zinc-900 text-white" : "text-zinc-700 hover:bg-zinc-100"
            }`}
          >
            {link.label}
          </Link>
        );
      })}
    </nav>
  );
}
