import { ENGINE_LABELS } from '@cq/core';
import type { Extraction } from '@cq/extraction';
import { seeded, shuffled } from './random';
import type { StoredAnswer } from './stored';

/*
 * The local review page (step 05 testing instruction 2): answers next to their extraction, with
 * each brand's mentions marked in the text. Written to the gitignored .data/ folder and opened
 * from disk: no script, no network, and every piece of answer text escaped, as it is data (F1-17).
 */

export interface ReviewItem {
  readonly answer: StoredAnswer;
  readonly extraction: Extraction;
}

/** `count` answers at random, at least `nonEnglish` of them in Hindi or Hinglish, in answer order. */
export function pickForReview(
  answers: readonly StoredAnswer[],
  count: number,
  seed: number,
  nonEnglish = 3,
): StoredAnswer[] {
  const order = shuffled(answers, seeded(seed));
  const first = order.filter((answer) => answer.language !== 'en').slice(0, Math.min(nonEnglish, count));
  const rest = order.filter((answer) => !first.includes(answer)).slice(0, count - first.length);
  return [...first, ...rest].sort((a, b) => a.id.localeCompare(b.id));
}

const escape = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

interface Mark {
  readonly start: number;
  readonly end: number;
  readonly css: string;
  readonly title: string;
}

/** The answer text with brand mentions (and doubtful matches) marked. */
export function markedText(text: string, extraction: Extraction): string {
  const marks: Mark[] = [
    ...extraction.brands.flatMap((brand) =>
      brand.spans.map((span) => ({
        start: span.start,
        end: span.end,
        css: brand.role,
        title: `${brand.position}. ${brand.name} (${brand.role}, ${brand.foundBy})`,
      })),
    ),
    ...extraction.review.map((item) => ({
      start: item.start,
      end: item.end,
      css: 'doubtful',
      title: `in review: ${item.brandId} (${item.reason})`,
    })),
  ]
    .filter((mark) => mark.end > mark.start && mark.end <= text.length)
    .sort((a, b) => a.start - b.start || b.end - a.end);
  let out = '';
  let at = 0;
  for (const mark of marks) {
    if (mark.start < at) continue; // Overlapping marks: the first one wins.
    out += escape(text.slice(at, mark.start));
    out += `<mark class="${mark.css}" title="${escape(mark.title)}">${escape(text.slice(mark.start, mark.end))}</mark>`;
    at = mark.end;
  }
  return out + escape(text.slice(at));
}

const cells = (row: readonly string[], tag = 'td') =>
  `<tr>${row.map((cell) => `<${tag}>${cell}</${tag}>`).join('')}</tr>`;

function tableOf(head: readonly string[], rows: readonly (readonly string[])[], empty: string): string {
  if (rows.length === 0) return `<p class="empty">${escape(empty)}</p>`;
  return `<table>${cells(head.map(escape), 'th')}${rows.map((row) => cells(row)).join('')}</table>`;
}

function section(item: ReviewItem): string {
  const { answer, extraction } = item;
  const answered =
    extraction.llm.answeredBy === null ? undefined : extraction.llm.calls[extraction.llm.answeredBy];
  const status =
    extraction.status === 'complete'
      ? extraction.llm.skipped
        ? 'complete: LLM skipped (SP-23)'
        : answered
          ? `complete: ${answered.model}`
          : 'complete'
      : extraction.status === 'llm_failed'
        ? `LLM failed (${extraction.llm.failure ?? ''})`
        : extraction.status === 'llm_unavailable'
          ? 'alias stage only (no model)'
          : extraction.status;
  const brands = tableOf(
    ['#', 'Brand', 'Role', 'Found by', 'Mentions', 'Sentiment', 'Phrases'],
    extraction.brands.map((brand) => [
      String(brand.position),
      escape(brand.name),
      brand.role,
      brand.foundBy,
      String(brand.mentionCount),
      brand.sentiment ?? '<span class="empty">not checked</span>',
      brand.phrases.map((phrase) => `“${escape(phrase)}”`).join('<br>'),
    ]),
    'No brand named.',
  );
  const review = tableOf(
    ['Brand', 'Alias', 'Why'],
    extraction.review.map((entry) => [escape(entry.brandId), escape(entry.alias), entry.reason]),
    'No doubtful matches.',
  );
  const sources = tableOf(
    ['#', 'Site', 'Class', 'Sub-type', 'Brand', 'Title'],
    extraction.sources.citations.map((citation) => [
      String(citation.position),
      escape(citation.site ?? citation.kind),
      citation.class,
      citation.subtype ?? '',
      escape(citation.brandId ?? ''),
      escape(citation.title ?? ''),
    ]),
    'The engine showed no sources.',
  );
  const flags = Object.entries(extraction.sources.flags)
    .filter(([, on]) => on)
    .map(([flag]) => flag);
  const newBrands = extraction.newBrands.map((brand) => `${escape(brand.name)} (${brand.seenBy.join(', ')})`);
  return `<section id="${escape(answer.id)}">
<h2>${escape(answer.id)} · ${escape(ENGINE_LABELS[answer.engine])} · ${escape(answer.language)}</h2>
<p class="meta">Prompt ${escape(answer.promptId)}, run ${answer.run}: “${escape(answer.prompt)}”<br>${escape(status)}; cost ${extraction.costMicros} millionths of a dollar${flags.length > 0 ? `; flags: ${flags.join(', ')}` : ''}${newBrands.length > 0 ? `<br>New brands: ${newBrands.join(', ')}` : ''}</p>
<div class="pair"><pre class="answer">${markedText(answer.parsed.markdown, extraction)}</pre>
<div class="facts"><h3>Brands</h3>${brands}<h3>Doubtful matches</h3>${review}<h3>Sources</h3>${sources}</div></div>
</section>`;
}

/** The page. */
export function reviewPage(title: string, note: string, items: readonly ReviewItem[]): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)}</title>
<style>
body { font: 14px/1.5 system-ui, sans-serif; margin: 24px; color: #1d1d1f; }
h1 { font-size: 20px; } h2 { font-size: 16px; margin-top: 32px; } h3 { font-size: 13px; margin: 12px 0 4px; }
.meta, .note { color: #555; }
.pair { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 16px; }
pre.answer { white-space: pre-wrap; font: 13px/1.55 ui-sans-serif, system-ui, "Noto Sans Devanagari", sans-serif; background: #f7f7f8; padding: 12px; border-radius: 6px; max-height: 640px; overflow: auto; }
mark { border-radius: 3px; padding: 0 2px; }
mark.client { background: #c7e3ff; } mark.rival { background: #ffe1b3; } mark.unknown { background: #e3d7ff; }
mark.doubtful { background: none; outline: 1px dashed #c00; }
table { border-collapse: collapse; width: 100%; font-size: 12px; }
th, td { border-bottom: 1px solid #e5e5e5; padding: 3px 6px; text-align: left; vertical-align: top; }
.empty { color: #888; }
</style>
</head>
<body>
<h1>${escape(title)}</h1>
<p class="note">${escape(note)} Marks: <mark class="client">client</mark> <mark class="rival">rival</mark> <mark class="unknown">not tracked</mark> <mark class="doubtful">doubtful, in review</mark>.</p>
<p>${items.map((item) => `<a href="#${escape(item.answer.id)}">${escape(item.answer.id)}</a>`).join(' · ')}</p>
${items.map(section).join('\n')}
</body>
</html>
`;
}
