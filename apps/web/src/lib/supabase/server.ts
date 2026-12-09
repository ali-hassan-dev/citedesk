import "server-only";
import { createServerClient } from "@supabase/ssr";
import { io } from "next/cache";
import { cookies } from "next/headers";
import { publicEnv } from "@/lib/env";
import type { Database } from "./database.types";

/**
 * A Supabase client that acts as the logged-in user, for Server Components,
 * Server Actions and Route Handlers. It reads the login cookie, so every
 * query runs with that user's identity and Postgres applies the RLS rules.
 * Create a new one per request; never share it between requests.
 */
export async function createClient() {
  const cookieStore = await cookies();
  // The client checks token expiry with the clock, and everything it loads
  // belongs to one person, so it must never run while Next.js prerenders a
  // page. io() pauses here during prerendering and does nothing on a real
  // request.
  await io();

  return createServerClient<Database>(
    publicEnv.NEXT_PUBLIC_SUPABASE_URL,
    publicEnv.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    {
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll(cookiesToSet) {
          try {
            for (const { name, value, options } of cookiesToSet) {
              cookieStore.set(name, value, options);
            }
          } catch {
            // Server Components can't set cookies. That's fine: the proxy
            // (src/proxy.ts) refreshes the session on every request.
          }
        },
      },
    },
  );
}
