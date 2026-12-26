/**
 * The game rules card turns links into "watch video" buttons (`app/src/lib/textLinks.ts`).
 */
const { splitTextLinks } = require("../../../app/src/lib/textLinks") as {
  splitTextLinks: (s: string) => { text: string; links: string[] };
};

const DRIVE = "https://drive.google.com/file/d/1AbC_d-9/view?usp=sharing&t=2";
const YT = "https://www.youtube.com/watch?v=abc_123-x&list=PL1#t=30";

describe("splitTextLinks", () => {
  it("leaves text without a link exactly as it is", () => {
    const s = "  নিয়ম ১।\n\n\n\nভিডিও:\nftp://x.org javascript:alert(1) www.example.com ";
    expect(splitTextLinks(s)).toEqual({ text: s, links: [] });
  });

  it("takes one link out with its label line", () => {
    expect(splitTextLinks(`দুই দলে খেলা।\nভিডিও: ${DRIVE}`)).toEqual({ text: "দুই দলে খেলা।", links: [DRIVE] });
  });

  it("drops a label that sits on the line above the link", () => {
    expect(splitTextLinks(`নিয়ম।\nভিডিও লিংক ঃ\n${YT}\nশেষ।`)).toEqual({ text: "নিয়ম।\nশেষ।", links: [YT] });
  });

  it("keeps several links in order, once each", () => {
    expect(splitTextLinks(`ক\nভিডিও ১: ${DRIVE}\r\nভিডিও ২: ${YT}\nআবার ${DRIVE}`)).toEqual({
      text: "ক\nআবার",
      links: [DRIVE, YT],
    });
  });

  it("ends the link before Bangla punctuation, a full stop or a bracket", () => {
    expect(splitTextLinks(`দেখুন ${DRIVE}। তারপর খেলুন`)).toEqual({ text: "দেখুন । তারপর খেলুন", links: [DRIVE] });
    expect(splitTextLinks(`খেলা (${YT}) মাঠে`)).toEqual({ text: "খেলা মাঠে", links: [YT] });
    expect(splitTextLinks(`খেলা [ভিডিও: ${DRIVE}].`).links).toEqual([DRIVE]);
    expect(splitTextLinks(`${DRIVE}, ${YT}.`).links).toEqual([DRIVE, YT]);
    expect(splitTextLinks(`${DRIVE}টি`).links).toEqual([DRIVE]);
  });

  it("keeps a bracket that is part of the link, and lowers a capitalised scheme", () => {
    expect(splitTextLinks("https://en.wikipedia.org/wiki/Tag_(game)").links).toEqual(["https://en.wikipedia.org/wiki/Tag_(game)"]);
    expect(splitTextLinks("Https://youtu.be/a1").links).toEqual(["https://youtu.be/a1"]);
  });

  it("keeps the words of a line that has more than a label", () => {
    expect(splitTextLinks(`ভিডিওর মতো বল ছুড়ুন: ${YT}`).text).toBe("ভিডিওর মতো বল ছুড়ুন:");
  });
});
