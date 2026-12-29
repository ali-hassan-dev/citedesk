// Which text colour can be read on the widget's colour. Safe in browser
// components. public/widget.js has its own copy of readableOn(), because it
// loads nothing else; e2e/widget.spec.ts checks that both agree.

export const DEFAULT_COLOR = "#18181b";
export const COLOR_PATTERN = /^#[0-9a-f]{6}$/;

/** WCAG 2 relative luminance of "#rrggbb", 0 for black to 1 for white. */
function luminance(color: string): number {
  const [red, green, blue] = [1, 3, 5].map((start) => {
    const value = Number.parseInt(color.slice(start, start + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

/** WCAG 2 contrast between two colours, 1 to 21. */
export function contrast(first: string, second: string): number {
  const [light, dark] = [luminance(first), luminance(second)].sort((a, b) => b - a) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

/** White or black, whichever is easier to read. It is always at least 4.5 to 1. */
export function readableOn(color: string): "#ffffff" | "#000000" {
  return contrast(color, "#ffffff") >= contrast(color, "#000000") ? "#ffffff" : "#000000";
}

/** What to tell the owner about a colour, or null when it is fine. 3 to 1 is WCAG's minimum for buttons. */
export function colorWarning(color: string): string | null {
  if (!COLOR_PATTERN.test(color) || contrast(color, "#ffffff") >= 3) return null;
  return "This colour is hard to see on a white page. Pick a darker one, so visitors can find the chat.";
}
