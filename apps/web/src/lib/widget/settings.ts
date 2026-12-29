import { z } from "zod";
import { workspaceIdSchema } from "@/lib/validation";
import { COLOR_PATTERN } from "./color";

// The Widget page's form. The database checks the same limits again.
// Safe in browser components.

export const MAX_SITES = 5;
export const MAX_NAME_CHARACTERS = 40;
export const MAX_GREETING_CHARACTERS = 200;
export const MAX_STARTERS = 3;
export const MAX_STARTER_CHARACTERS = 120;

/**
 * Turns what somebody typed into the exact address a browser sends, such as
 * "https://www.shop.com". A missing https:// is added and a page after the
 * address is dropped, because it's always the whole website that is allowed.
 */
export function readSite(typed: string): { ok: true; site: string } | { ok: false; message: string } {
  const text = typed.trim();
  const refuse = (why: string) => ({ ok: false as const, message: `"${text.slice(0, 80)}" ${why}` });
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return refuse("isn't a website address. Write it like https://www.shop.com");
  }
  const onThisComputer = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol === "http:" && onThisComputer) return { ok: true, site: url.origin };
  if (url.protocol !== "https:") return refuse("has to start with https://");
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(url.hostname)) {
    return refuse("has to be one exact address, like https://www.shop.com");
  }
  return { ok: true, site: url.origin };
}

const sites = z.string({ error: "Enter at least one website." }).transform((typed, context) => {
  const found = new Set<string>();
  for (const line of typed.split(/[\s,]+/).filter(Boolean)) {
    const result = readSite(line);
    if (!result.ok) {
      context.addIssue({ code: "custom", message: result.message });
      return z.NEVER;
    }
    found.add(result.site);
  }
  if (found.size > MAX_SITES) {
    context.addIssue({ code: "custom", message: `You can add ${MAX_SITES} websites at most.` });
    return z.NEVER;
  }
  return [...found];
});

export const widgetSettingsSchema = z
  .object({
    workspaceId: workspaceIdSchema,
    enabled: z.boolean(),
    /** "Visitors will be able to read parts of these documents." */
    confirmed: z.boolean(),
    name: z
      .string({ error: "Give the assistant a name." })
      .trim()
      .min(1, { error: "Give the assistant a name." })
      .max(MAX_NAME_CHARACTERS, { error: `The name can be at most ${MAX_NAME_CHARACTERS} characters.` }),
    greeting: z
      .string({ error: "Write a greeting." })
      .trim()
      .min(1, { error: "Write a greeting." })
      .max(MAX_GREETING_CHARACTERS, { error: `The greeting can be at most ${MAX_GREETING_CHARACTERS} characters.` }),
    color: z.string().toLowerCase().regex(COLOR_PATTERN, { error: "Pick a colour." }),
    sites,
  })
  .refine((settings) => !settings.enabled || settings.sites.length > 0, {
    error: "Add the address of your website before you switch the widget on.",
  });

export const startersSchema = z.object({
  workspaceId: workspaceIdSchema,
  /** One for each position. An empty one is removed. */
  questions: z
    .array(
      z
        .string()
        .trim()
        .max(MAX_STARTER_CHARACTERS, { error: `A starter question can be at most ${MAX_STARTER_CHARACTERS} characters.` }),
    )
    .length(MAX_STARTERS)
    .refine(
      (questions) => {
        const asked = questions.filter(Boolean).map((question) => question.toLowerCase());
        return new Set(asked).size === asked.length;
      },
      { error: "Two of the questions are the same." },
    ),
});
