/**
 * Split a free-text note into its words and its http(s) links, so a screen can show a
 * button per link instead of a URL nobody can tap. Display only: the stored text is
 * never rewritten.
 */

// URL characters are ASCII only, so a Bangla word or "।" typed right after a link ends it.
const LINK = /https?:\/\/[A-Za-z0-9][A-Za-z0-9\-._~:/?#\[\]@!$&'()*+,;=%]*/gi;

// A line that only introduces a link ("ভিডিও:", "ভিডিও লিংক ২ -") says nothing once the link is a button.
const LABEL_ONLY = /^(?:[\s()[\]{}<>,.;।|•*:ঃ：=\-–—0-9০-৯]|ভিডি[^\s:ঃ()-]*|লিংক|লিঙ্ক|ইউটিউব|দেখুন|videos?|links?|youtube|watch)*$/i;

/** Drop sentence punctuation and a closing bracket that belongs to the sentence, not the URL. */
function trimLink(raw: string): string {
  const count = (s: string, c: string): number => s.split(c).length - 1;
  let url = raw;
  for (;;) {
    const last = url.slice(-1);
    const extra =
      ".,;:!?'".includes(last) ||
      (last === ")" && count(url, ")") > count(url, "(")) ||
      (last === "]" && count(url, "]") > count(url, "["));
    if (!extra) return url;
    url = url.slice(0, -1);
  }
}

export function splitTextLinks(source: string): { text: string; links: string[] } {
  const links: string[] = [];
  const lines: string[] = [];
  for (const line of source.split(/\r?\n/)) {
    let found = false;
    const rest = line.replace(LINK, (raw) => {
      found = true;
      const url = trimLink(raw);
      // Phone keyboards capitalise "Https://", which Android will not open.
      const link = url.replace(/^https?/i, (scheme) => scheme.toLowerCase());
      if (!links.includes(link)) links.push(link);
      return raw.slice(url.length);
    });
    if (!found) {
      lines.push(line);
      continue;
    }
    const cleaned = rest.replace(/\(\s*\)|\[\s*\]|<\s*>/g, "").replace(/[ \t]{2,}/g, " ").trim();
    if (!LABEL_ONLY.test(cleaned)) {
      lines.push(cleaned);
      continue;
    }
    // The label may sit on its own line above the link.
    const above = lines[lines.length - 1]?.trim() ?? "";
    if (/[:ঃ：\-–—]$/.test(above) && LABEL_ONLY.test(above)) lines.pop();
  }
  if (links.length === 0) return { text: source, links };
  return { text: lines.join("\n").replace(/\n{3,}/g, "\n\n").trim(), links };
}
