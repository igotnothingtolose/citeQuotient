/**
 * Query parameters that only track a click, such as `utm_source` (ChatGPT adds
 * `utm_source=chatgpt.com`) and Google's `srsltid`. The page fetcher drops them from its cache key
 * and extraction drops them from cited URLs (F3-05), so a page reached through different links is
 * one page.
 */
export const TRACKING_PARAM =
  /^(?:utm_[a-z0-9_]+|gclid|gclsrc|gbraid|wbraid|dclid|fbclid|msclkid|yclid|twclid|ttclid|li_fat_id|mc_cid|mc_eid|_ga|_gl|_hsenc|_hsmi|igshid|srsltid|ref_src|oly_anon_id|oly_enc_id|vero_id|mkt_tok)$/i;

export function isTrackingParam(name: string): boolean {
  return TRACKING_PARAM.test(name);
}
