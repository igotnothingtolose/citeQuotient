import { isBrandedPrompt, type AliasRule, type Language, type Market } from '@cq/core';

/**
 * Prompt suggestions (step 07 section 4.2; F8-06): a project's first prompts, from an audit's
 * questions once step 10 runs audits, or from category templates for each intent — discovery,
 * comparison, problem, price and brand — in the project's languages. Templates follow the
 * prototype's drafted questions and, for Hinglish and Hindi, the phrasing of `prompts.csv`. Each
 * starts weekly; a prompt naming the client or one of its aliases is branded and kept out of the
 * headline numbers (F2-03), by the rule the prompt editor uses (`isBrandedPrompt`), as brand
 * questions always are.
 */

export const PROMPT_INTENTS = ['discovery', 'comparison', 'problem', 'price', 'brand'] as const;
export type PromptIntent = (typeof PROMPT_INTENTS)[number];

export const INTENT_LABELS: Readonly<Record<PromptIntent, string>> = {
  discovery: 'Discovery',
  comparison: 'Comparison',
  problem: 'Problem',
  price: 'Price',
  brand: 'Brand',
};

export interface PromptSuggestion {
  readonly text: string;
  readonly intent: PromptIntent;
  readonly language: Language;
  /** Names the client: kept out of the headline numbers and shown in its own panel. */
  readonly branded: boolean;
  readonly source: 'template' | 'audit';
}

export interface AuditQuestion {
  readonly text: string;
  readonly intent: PromptIntent;
  readonly language: Language;
}

export interface PromptInput {
  readonly brand: string;
  /** What the brand sells, in the words buyers use: "CRM software", "sunscreen". */
  readonly category: string;
  readonly market: Market;
  readonly languages: readonly Language[];
  /** Rival names, as setup lists them. */
  readonly rivals: readonly string[];
  /** The client's aliases as confirmed, for the branded mark. */
  readonly aliases?: readonly AliasRule[];
  /** An audit's questions (step 10): used instead of the templates. */
  readonly auditQuestions?: readonly AuditQuestion[];
  /** An audit drafts from the longer lists (step 10); guided setup suggests from the shorter ones. */
  readonly forAudit?: boolean;
}

/** `prompts.text` is a question, not an essay. */
export const MAX_PROMPT_LENGTH = 300;

interface Words {
  /** The category in lower case (English and Hinglish), or as typed (Hindi). */
  readonly c: string;
  readonly market: string;
  readonly price: string;
  readonly brand: string;
  readonly rivals: readonly string[];
}

type Template = readonly [PromptIntent, (w: Words) => string | null];

const r = (w: Words, index: number): string | null => w.rivals[index] ?? null;

const EN: readonly Template[] = [
  ['discovery', (w) => `best ${w.c} in ${w.market}`],
  ['discovery', (w) => `top-rated ${w.c} in ${w.market}`],
  ['discovery', (w) => `most trusted ${w.c} brands`],
  ['discovery', (w) => `${w.c} recommended by experts`],
  ['discovery', (w) => `best ${w.c} for beginners`],
  ['discovery', (w) => `${w.c} with the best reviews`],
  ['comparison', (w) => (r(w, 1) ? `${r(w, 0)} vs ${r(w, 1)}` : null)],
  ['comparison', (w) => (r(w, 0) ? `best alternative to ${r(w, 0)}` : null)],
  ['comparison', (w) => `${w.c} compared: which is the best value`],
  ['comparison', (w) => (r(w, 2) ? `${r(w, 2)} alternatives` : `how do the top ${w.c} brands compare`)],
  ['problem', (w) => `${w.c} that’s easy to get started with`],
  ['problem', (w) => `${w.c} with good customer support`],
  ['problem', (w) => `how to choose the right ${w.c}`],
  ['problem', (w) => `${w.c} with transparent pricing`],
  ['price', (w) => `cheapest ${w.c} in ${w.market}`],
  ['price', (w) => `${w.c} under ${w.price}`],
  ['price', (w) => `${w.c} prices compared`],
  ['price', (w) => `affordable ${w.c} options`],
  ['price', (w) => `${w.c} with monthly plans`],
  ['brand', (w) => `Is ${w.brand} good?`],
  ['brand', (w) => `${w.brand} reviews`],
];

const HINGLISH: readonly Template[] = [
  ['discovery', (w) => `${w.c} ke liye best option kaunsa hai`],
  ['discovery', (w) => `${w.market} mein best ${w.c} kaunsa hai`],
  ['discovery', (w) => `sabse trusted ${w.c} brands kaunse hain`],
  ['comparison', (w) => (r(w, 1) ? `${r(w, 0)} ya ${r(w, 1)}, kaunsa better hai` : null)],
  ['comparison', (w) => (r(w, 0) ? `${r(w, 0)} ka best alternative kaunsa hai` : null)],
  ['comparison', (w) => (r(w, 0) ? null : `${w.c} mein sabse value for money option kaunsa hai`)],
  ['problem', (w) => `achhe customer support wala ${w.c} kaunsa hai`],
  ['problem', (w) => `${w.c} choose karte waqt kya dekhna chahiye`],
  ['price', (w) => `sabse sasta ${w.c} ${w.market} mein`],
  ['price', (w) => `${w.price} se kam mein best ${w.c}`],
  ['brand', (w) => `${w.brand} kaisa hai`],
  ['brand', (w) => `kya ${w.brand} achha hai`],
];

// Hindi agrees with the noun's gender, which a typed category does not tell: the templates lean on
// ब्रांड and विकल्प (both masculine) so every sentence agrees whatever the category is.
const HINDI: readonly Template[] = [
  ['discovery', (w) => `${w.market} में सबसे अच्छे ${w.c} ब्रांड कौन से हैं`],
  ['discovery', (w) => `${w.c} के लिए सबसे अच्छा विकल्प कौन सा है`],
  ['comparison', (w) => (r(w, 1) ? `${r(w, 0)} या ${r(w, 1)}, कौन सा बेहतर है` : null)],
  ['comparison', (w) => (r(w, 0) ? `${r(w, 0)} का सबसे अच्छा विकल्प कौन सा है` : null)],
  ['comparison', (w) => (r(w, 0) ? null : `${w.c} में सबसे किफ़ायती विकल्प कौन सा है`)],
  ['problem', (w) => `अच्छी ग्राहक सेवा देने वाला ${w.c} ब्रांड कौन सा है`],
  ['problem', (w) => `${w.c} चुनते समय किन बातों का ध्यान रखें`],
  ['price', (w) => `${w.market} में सबसे सस्ता ${w.c} ब्रांड कौन सा है`],
  ['price', (w) => `${w.price} से कम में ${w.c} का सबसे अच्छा विकल्प कौन सा है`],
  ['brand', (w) => `क्या ${w.brand} अच्छा है`],
  ['brand', (w) => `${w.brand} के बारे में लोगों की राय क्या है`],
];

const TEMPLATES: Readonly<Record<Language, readonly Template[]>> = { en: EN, hinglish: HINGLISH, hi: HINDI };

/**
 * More questions of each intent, for an audit (step 10, F1-02): it asks up to 25 in one language, 8
 * discovery, 5 comparison, 5 problem, 6 price and 1 brand, with or without rivals. Guided setup
 * keeps its shorter lists, since a plan's weekly prompts are fewer.
 */
const AUDIT_MORE: Readonly<Record<Language, readonly Template[]>> = {
  en: [
    ['discovery', (w) => `most popular ${w.c} in ${w.market}`],
    ['discovery', (w) => `which ${w.c} do people like most`],
    ['comparison', (w) => `which ${w.c} gives the best value for money`],
    ['comparison', (w) => `top ${w.c} options side by side`],
    ['comparison', (w) => `differences between the leading ${w.c} brands`],
    ['problem', (w) => `what to look for in ${w.c}`],
    ['price', (w) => `how much does ${w.c} cost in ${w.market}`],
  ],
  hinglish: [
    ['discovery', (w) => `top 5 ${w.c} kaunse hain ${w.market} mein`],
    ['discovery', (w) => `beginners ke liye best ${w.c} kaunsa hai`],
    ['discovery', (w) => `experts kaunsa ${w.c} recommend karte hain`],
    ['discovery', (w) => `sabse achhe reviews wala ${w.c} kaunsa hai`],
    ['discovery', (w) => `log sabse zyada kaunsa ${w.c} choose karte hain`],
    ['comparison', (w) => `top ${w.c} brands ka comparison`],
    ['comparison', (w) => `kaunsa ${w.c} paisa vasool hai`],
    ['comparison', (w) => `${w.c} ke top options mein kya farak hai`],
    ['comparison', (w) => `${w.c} mein sabse better brand kaunsa hai`],
    ['problem', (w) => `easy to use ${w.c} kaunsa hai`],
    ['problem', (w) => `pehli baar ${w.c} lena hai, kaise choose karein`],
    ['problem', (w) => `${w.c} lene se pehle kin galtiyon se bachna chahiye`],
    ['price', (w) => `${w.c} ka price kitna hota hai`],
    ['price', (w) => `kam budget mein achha ${w.c} kaunsa hai`],
    ['price', (w) => `${w.c} ke monthly plans kitne ke hote hain`],
    ['price', (w) => `sasta aur achha ${w.c} batao`],
  ],
  hi: [
    ['discovery', (w) => `${w.market} के सबसे भरोसेमंद ${w.c} ब्रांड कौन से हैं`],
    ['discovery', (w) => `${w.c} के टॉप 5 ब्रांड कौन से हैं`],
    ['discovery', (w) => `विशेषज्ञ ${w.c} के लिए कौन सा ब्रांड सुझाते हैं`],
    ['discovery', (w) => `नए लोगों के लिए ${w.c} का सबसे अच्छा विकल्प कौन सा है`],
    ['discovery', (w) => `सबसे अच्छी रेटिंग वाला ${w.c} ब्रांड कौन सा है`],
    ['discovery', (w) => `लोग ${w.c} के लिए सबसे ज़्यादा कौन सा ब्रांड चुनते हैं`],
    ['comparison', (w) => `${w.c} के बड़े ब्रांडों में क्या फ़र्क है`],
    ['comparison', (w) => `${w.c} के टॉप विकल्पों की तुलना`],
    ['comparison', (w) => `पैसे के हिसाब से ${w.c} का कौन सा ब्रांड सबसे सही है`],
    ['comparison', (w) => `${w.c} का कौन सा ब्रांड सबसे बेहतर है`],
    ['problem', (w) => `आसानी से शुरू करने के लिए ${w.c} का कौन सा विकल्प सही है`],
    ['problem', (w) => `पहली बार ${w.c} चुनते समय क्या देखना चाहिए`],
    ['problem', (w) => `${w.c} लेने से पहले किन गलतियों से बचना चाहिए`],
    ['price', (w) => `${w.c} की कीमत कितनी होती है`],
    ['price', (w) => `कम बजट में ${w.c} का अच्छा विकल्प कौन सा है`],
    ['price', (w) => `${w.c} के मासिक प्लान कितने के होते हैं`],
    ['price', (w) => `सस्ता और अच्छा ${w.c} ब्रांड कौन सा है`],
  ],
};

const MARKET_WORDS: Readonly<Record<Language, Readonly<Record<Market, string>>>> = {
  en: { IN: 'India', US: 'the US', UK: 'the UK' },
  hinglish: { IN: 'india', US: 'US', UK: 'UK' },
  hi: { IN: 'भारत', US: 'अमेरिका', UK: 'ब्रिटेन' },
};

/** A price that reads as "affordable" in each market (the prototype's thresholds). */
const PRICE_WORDS: Readonly<Record<Language, Readonly<Record<Market, string>>>> = {
  en: { IN: '₹1,000', US: '$50', UK: '£50' },
  hinglish: { IN: '1000 rupaye', US: '50 dollar', UK: '50 pound' },
  hi: { IN: '₹1,000', US: '$50', UK: '£50' },
};

const tidy = (value: string): string => value.replace(/\s+/g, ' ').trim();

/**
 * Whether a prompt names the client: its name or a confirmed alias, each with its case rule, as
 * the prompt editor marks prompts (F2-03).
 */
export function brandedBy(text: string, brand: string, aliases: readonly AliasRule[] = []): boolean {
  return isBrandedPrompt(text, [{ alias: brand }, ...aliases]);
}

/** The suggested prompts, one per template that fits, by language then intent; each text once. */
export function suggestPrompts(input: PromptInput): PromptSuggestion[] {
  const brand = tidy(input.brand);
  const aliases = input.aliases ?? [];
  const seen = new Set<string>();
  const out: PromptSuggestion[] = [];
  const add = (
    text: string,
    intent: PromptIntent,
    language: Language,
    source: PromptSuggestion['source'],
  ) => {
    const clean = tidy(text);
    const key = clean.toLowerCase();
    if (clean === '' || clean.length > MAX_PROMPT_LENGTH || seen.has(key)) return;
    seen.add(key);
    out.push({
      text: clean,
      intent,
      language,
      branded: intent === 'brand' || brandedBy(clean, brand, aliases),
      source,
    });
  };

  if (input.auditQuestions && input.auditQuestions.length > 0) {
    for (const question of input.auditQuestions)
      add(question.text, question.intent, question.language, 'audit');
    return out;
  }

  const category = tidy(input.category);
  const rivals = input.rivals.map(tidy).filter((name) => name !== '');
  for (const language of input.languages) {
    const words: Words = {
      c: language === 'hi' ? category : category.toLowerCase(),
      market: MARKET_WORDS[language][input.market],
      price: PRICE_WORDS[language][input.market],
      brand,
      rivals,
    };
    const templates = input.forAudit
      ? [...TEMPLATES[language], ...AUDIT_MORE[language]]
      : TEMPLATES[language];
    for (const intent of PROMPT_INTENTS) {
      for (const [templateIntent, make] of templates) {
        if (templateIntent !== intent) continue;
        const text = make(words);
        if (text !== null) add(text, intent, language, 'template');
      }
    }
  }
  return out;
}
