import { describe, expect, it } from "vitest";
import { knownFigures, unknownFigures } from "./figures";

const RETURNS = `You can return unused items within 30 days. Refunds take five business days.
Shipping is free on orders over $75, otherwise it costs $6.95. We are open from 9:00 to 17:30.
Send form RT-100 with the item. The sale ends on 5 January 2027. Tents hold up to 1,500 mm of rain.`;

const check = (sentence: string, source = RETURNS) => unknownFigures(sentence, knownFigures([source]));

describe("unknownFigures", () => {
  it.each([
    ["the same figures", "You have 30 days, and shipping is free over $75."],
    ["a price with cents left off", "Free over $75.00, otherwise $6.95."],
    ["a unit joined to the number", "There is a 30-day window."],
    ["a number the source writes as a word", "Refunds take 5 business days."],
    ["a word the source writes as a number", "You have thirty days."],
    ["times written shorter", "We open at 9 am and close at 17:30."],
    ["a thousands comma left out", "It holds 1500 mm of rain."],
    ["a code in other spacing or case", "Send form rt 100, also known as RT-100."],
    ["dates", "The sale ends on January 5, 2027."],
    ["source numbers and list numbers", "1. Fill in the form. [2]\n2. Send it back. [3, 4]"],
    ["counting words without a unit", "There are two ways to do it."],
    ["no figures at all", "Yes, you can."],
  ])("accepts %s", (_name, sentence) => {
    expect(check(sentence)).toEqual([]);
  });

  it.each([
    ["a made-up number", "You have 60 days.", ["60"]],
    ["a made-up price", "Shipping costs $7.95.", ["7.95"]],
    ["a number written as a word", "You have sixty days.", ["sixty days"]],
    ["another code", "Send form RT-200.", ["RT-200"]],
    ["another month", "The sale ends on 5 February 2027.", ["5 February"]],
    ["one wrong end of a range", "It takes 5-8 days.", ["5-8"]],
    ["a year", "The sale ends on 5 January 2028.", ["2028"]],
  ])("finds %s", (_name, sentence, unknown) => {
    expect(check(sentence)).toEqual(unknown);
  });

  it("only knows the sections it was given", () => {
    expect(check("You have 30 days.", "Tents are waterproof.")).toEqual(["30"]);
  });
});
