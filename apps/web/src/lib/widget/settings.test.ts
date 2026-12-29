import { describe, expect, it } from "vitest";
import { MAX_SITES, readSite, startersSchema, widgetSettingsSchema } from "./settings";

const WORKSPACE = "0b7f3d52-6c1e-4a7e-9d55-0f4a4a1f9c11";
const FORM = {
  workspaceId: WORKSPACE,
  enabled: true,
  confirmed: true,
  name: "Larch",
  greeting: "Hello!",
  color: "#115E59",
  sites: "https://www.shop.com",
};
const problem = (form: object) => widgetSettingsSchema.safeParse(form).error?.issues[0]?.message;

describe("readSite", () => {
  it.each([
    ["https://www.shop.com", "https://www.shop.com"],
    ["www.shop.com", "https://www.shop.com"],
    ["  Shop.com/returns?a=1#top ", "https://shop.com"],
    ["https://shop.com:443", "https://shop.com"],
    ["https://shop.com:8443", "https://shop.com:8443"],
    ["http://localhost:4000/", "http://localhost:4000"],
    ["http://127.0.0.1:4000", "http://127.0.0.1:4000"],
  ])("reads %s as %s", (typed, site) => {
    expect(readSite(typed)).toEqual({ ok: true, site });
  });

  it.each(["http://shop.com", "ftp://shop.com", "https://*.shop.com", "shop", "null", "https://", "javascript://shop.com"])(
    "refuses %s",
    (typed) => {
      expect(readSite(typed).ok).toBe(false);
    },
  );
});

describe("the widget's settings", () => {
  it("reads one website per line, and each one once", () => {
    const settings = widgetSettingsSchema.parse({ ...FORM, sites: "shop.com\nhttps://shop.com/\n\n www.shop.com" });
    expect(settings.sites).toEqual(["https://shop.com", "https://www.shop.com"]);
    expect(settings.color).toBe("#115e59");
  });

  it("allows five websites at most", () => {
    const lines = Array.from({ length: MAX_SITES + 1 }, (_, number) => `https://shop${number}.com`);
    expect(problem({ ...FORM, sites: lines.slice(1).join("\n") })).toBeUndefined();
    expect(problem({ ...FORM, sites: lines.join("\n") })).toBe("You can add 5 websites at most.");
  });

  it("needs a website before it can be switched on", () => {
    expect(problem({ ...FORM, sites: "" })).toBe("Add the address of your website before you switch the widget on.");
    expect(problem({ ...FORM, sites: "", enabled: false })).toBeUndefined();
  });

  it("names the address that is wrong", () => {
    expect(problem({ ...FORM, sites: "shop.com\nhttp://shop.com" })).toBe('"http://shop.com" has to start with https://');
  });

  it("refuses an empty name, a long greeting and anything that isn't a colour", () => {
    expect(problem({ ...FORM, name: "  " })).toBe("Give the assistant a name.");
    expect(problem({ ...FORM, greeting: "a".repeat(201) })).toBe("The greeting can be at most 200 characters.");
    expect(problem({ ...FORM, color: "red;background:url(x)" })).toBe("Pick a colour.");
  });
});

describe("the starter questions", () => {
  const read = (...questions: string[]) => startersSchema.safeParse({ workspaceId: WORKSPACE, questions });

  it("takes three, and any of them can be empty", () => {
    expect(read(" How long is delivery? ", "", "").data?.questions).toEqual(["How long is delivery?", "", ""]);
    expect(read("One?", "Two?").success).toBe(false);
  });

  it("refuses the same question twice", () => {
    expect(read("Returns?", "returns?", "").error?.issues[0]?.message).toBe("Two of the questions are the same.");
  });
});
