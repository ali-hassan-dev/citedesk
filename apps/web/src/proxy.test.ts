import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { describe, expect, it, vi } from "vitest";
import { config } from "./proxy";

// Only the list of paths is tested here, so nothing has to be set up.
vi.mock("@/lib/supabase/proxy", () => ({ updateSession: vi.fn() }));

const checksSignIn = (url: string) => unstable_doesMiddlewareMatch({ config, nextConfig: {}, url });

describe("the sign-in check", () => {
  it.each(["/widget", "/widget.js", "/api/widget/pass", "/api/widget/chat", "/api/widget/look/wk_0", "/", "/_next/static/a.js", "/logo.png"])(
    "is skipped for %s",
    (url) => {
      expect(checksSignIn(url)).toBe(false);
    },
  );

  it.each([
    "/app",
    "/app/larchwood/widget",
    "/app/widget",
    "/app/widget.js",
    "/widget/settings",
    "/widgets",
    "/widget.json",
    "/login",
    "/invite/abc",
    "/auth/callback",
    "/api/chat",
    "/api/widgets/pass",
    "/app/api/widget/pass",
  ])("runs for %s", (url) => {
    expect(checksSignIn(url)).toBe(true);
  });
});
