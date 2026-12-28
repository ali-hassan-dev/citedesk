// The figure check. Every number, price, date and code in an answer must
// also be in the sections it cites. It can't prove that an answer is right
// ("30 days" passes when the source says "$30"), but it catches figures the
// model made up.

const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
  eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60,
  seventy: 70, eighty: 80, ninety: 90, hundred: 100,
}; // prettier-ignore

const WORD = Object.keys(NUMBER_WORDS).join("|");
const UNIT =
  "seconds?|minutes?|hours?|days?|nights?|weeks?|months?|years?|percent|dollars?|cents?|pounds?|euros?|kilos?|litres?|liters?|metres?|meters?|miles?|people|persons?|items?|times";
const MONTH = "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";

const NUMBER = /\d+(?:,\d{3})*(?:\.\d+)?/g;
// A run of letters and digits, held together by - . / : or ,
const TOKEN = /[\p{L}\d]+(?:[-./:,][\p{L}\d]+)*/gu;
const NUMBER_WORD = new RegExp(`\\b(${WORD})\\b`, "gi");
// "fourteen days", but not "two ways to pay".
const NUMBER_WORD_WITH_UNIT = new RegExp(`\\b(${WORD})[ -](?:(?:working|business|calendar|full|more) )?(?:${UNIT})\\b`, "gi");
const DATE = new RegExp(`\\b(?:\\d{1,2}(?:st|nd|rd|th)?(?: of)? (${MONTH})|(${MONTH})\\.? \\d{1,4})\\b`, "gi");
const ANY_MONTH = new RegExp(`\\b(${MONTH})\\b`, "gi");

/** Curly quotes, odd spaces, full-width digits and long dashes, all made plain. */
function plain(text: string): string {
  return text.normalize("NFKC").replace(/[\u2010-\u2015\u2212]/g, "-").replace(/:00\b/g, "");
}

const compact = (text: string) => text.toLowerCase().replace(/[^\p{L}\d]/gu, "");
const asNumber = (text: string) => String(Number(text.replaceAll(",", "")));
const numbersIn = (text: string) => (text.match(NUMBER) ?? []).map(asNumber);
const monthKey = (text: string) => text.slice(0, 3).toLowerCase();

/** Everything an answer may use, read once per answer. */
export type KnownFigures = { numbers: Set<string>; months: Set<string>; compactText: string };

export function knownFigures(sources: string[]): KnownFigures {
  const text = plain(sources.join("\n"));
  const words = [...text.matchAll(NUMBER_WORD)].map((match) => String(NUMBER_WORDS[match[1]!.toLowerCase()]));
  return {
    numbers: new Set([...numbersIn(text), ...words]),
    months: new Set([...text.matchAll(ANY_MONTH)].map((match) => monthKey(match[1]!))),
    compactText: compact(text),
  };
}

/** The figures in a sentence that none of the cited sections contain. */
export function unknownFigures(sentence: string, known: KnownFigures): string[] {
  const text = plain(sentence)
    .replace(/\[\d+(?:, ?\d+)*\]/g, " ") // source numbers
    .replace(/^\s*\d{1,2}[.)]\s/gm, " "); // "1." at the start of a list line
  const unknown = new Set<string>();

  for (const [token] of text.matchAll(TOKEN)) {
    if (!/\d/.test(token)) continue;
    if (/^\p{L}/u.test(token)) {
      // A code such as RT-100 has to be there as a whole.
      if (!known.compactText.includes(compact(token))) unknown.add(token);
    } else if (numbersIn(token).some((number) => !known.numbers.has(number))) {
      unknown.add(token);
    }
  }
  for (const match of text.matchAll(NUMBER_WORD_WITH_UNIT)) {
    if (!known.numbers.has(String(NUMBER_WORDS[match[1]!.toLowerCase()]))) unknown.add(match[0]);
  }
  for (const match of text.matchAll(DATE)) {
    if (!known.months.has(monthKey((match[1] ?? match[2])!))) unknown.add(match[0]);
  }
  return [...unknown];
}
