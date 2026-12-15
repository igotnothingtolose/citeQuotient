/**
 * robots.txt, read as RFC 9309 says (step 04 section 4.10, SP-25): the group naming our product
 * token, or else the `*` group, decides; within it the longest matching rule wins, and an `allow`
 * wins a tie. Step 10's crawler table asks the same parser about the nine AI crawlers.
 */

/** RFC 9309 asks crawlers to read at least the first 500 KiB of a robots.txt file. */
export const ROBOTS_MAX_BYTES = 500 * 1024;

export interface RobotsRule {
  readonly allow: boolean;
  /** The path pattern, percent-encoding normalised; `*` is any run of characters, a final `$` the end. */
  readonly pattern: string;
}

export interface RobotsGroup {
  /** Product tokens, lower-cased; `*` for every crawler. */
  readonly agents: readonly string[];
  readonly rules: readonly RobotsRule[];
}

export interface RobotsRules {
  readonly groups: readonly RobotsGroup[];
}

const AGENT_KEYS = new Set(['user-agent', 'useragent', 'user agent']);

/** Parses a robots.txt file. Anything that is not a group or a rule is ignored, as the RFC asks. */
export function parseRobots(text: string): RobotsRules {
  const groups: { agents: string[]; rules: RobotsRule[] }[] = [];
  let current: { agents: string[]; rules: RobotsRule[] } | null = null;
  let collectingAgents = false;

  for (const rawLine of text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();

    if (AGENT_KEYS.has(key)) {
      // Consecutive user-agent lines share one group; one after a rule starts the next group.
      if (!current || !collectingAgents) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      const token = productToken(value);
      if (token) current.agents.push(token);
      collectingAgents = true;
    } else if (key === 'allow' || key === 'disallow') {
      // Rules before the first user-agent line belong to no group.
      if (current) current.rules.push({ allow: key === 'allow', pattern: normalisePattern(value) });
      collectingAgents = false;
    }
    // Sitemap, crawl-delay and other records neither start nor end a group.
  }
  return { groups };
}

/**
 * Whether a crawler may fetch a path (with its query), such as `/pricing?plan=pro`. A file with no
 * group for the crawler and no `*` group allows everything; `/robots.txt` itself is always allowed.
 */
export function robotsAllows(rules: RobotsRules, crawler: string, path: string): boolean {
  const target = normalisePath(path);
  if (target === '/robots.txt') return true;
  const token = crawler.toLowerCase();
  let group = rules.groups.filter((candidate) => candidate.agents.includes(token));
  if (group.length === 0) group = rules.groups.filter((candidate) => candidate.agents.includes('*'));

  let best: RobotsRule | null = null;
  for (const { rules: groupRules } of group) {
    for (const rule of groupRules) {
      // An empty rule matches nothing (`Disallow:` with no path allows everything).
      if (rule.pattern === '' || !matches(rule.pattern, target)) continue;
      if (
        !best ||
        rule.pattern.length > best.pattern.length ||
        (rule.pattern.length === best.pattern.length && rule.allow && !best.allow)
      ) {
        best = rule;
      }
    }
  }
  return best?.allow ?? true;
}

/** The path and query robots.txt rules are matched against, from a URL. */
export function robotsPath(url: URL): string {
  return `${url.pathname || '/'}${url.search}`;
}

/**
 * The product token a user-agent line names: its leading letters, hyphens and underscores, as
 * RFC 9309 defines a product token (so `ExampleBot/2.1` names `examplebot`).
 */
function productToken(value: string): string {
  if (value.startsWith('*')) return '*';
  return /^[A-Za-z_-]+/.exec(value)?.[0].toLowerCase() ?? '';
}

/** Percent-encodes what a URL would encode and upper-cases escapes, so rules and paths compare alike. */
function normalisePattern(value: string): string {
  let out = '';
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    out += code <= 0x20 || code >= 0x7f ? encodeChar(char) : char;
  }
  return upperEscapes(out);
}

/** A lone surrogate cannot be encoded; it stands for the replacement character, as a decoder would. */
function encodeChar(char: string): string {
  try {
    return encodeURIComponent(char);
  } catch {
    return '%EF%BF%BD';
  }
}

function normalisePath(path: string): string {
  const withSlash = path.startsWith('/') ? path : `/${path}`;
  return upperEscapes(normalisePattern(withSlash));
}

function upperEscapes(value: string): string {
  return value.replace(/%[0-9a-f]{2}/gi, (escape) => escape.toUpperCase());
}

/**
 * Wildcard matching without regular expressions, so no pattern can make it slow: `*` matches any
 * run of characters and a final `$` anchors the end; otherwise a rule is a prefix.
 */
function matches(pattern: string, path: string): boolean {
  const anchored = pattern.endsWith('$');
  const body = anchored ? pattern.slice(0, -1) : `${pattern}*`;
  let p = 0;
  let s = 0;
  let star = -1;
  let mark = 0;
  while (s < path.length) {
    if (p < body.length && body[p] !== '*' && body[p] === path[s]) {
      p += 1;
      s += 1;
    } else if (p < body.length && body[p] === '*') {
      star = p;
      p += 1;
      mark = s;
    } else if (star !== -1) {
      p = star + 1;
      mark += 1;
      s = mark;
    } else {
      return false;
    }
  }
  while (p < body.length && body[p] === '*') p += 1;
  return p === body.length;
}
