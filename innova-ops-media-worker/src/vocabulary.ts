export type VocabularyCorrection = {
  from: string;
  to: string;
  reason: string;
};

export type VocabularyNormalizationResult = {
  rawTranscript: string;
  normalizedTranscript: string;
  corrections: VocabularyCorrection[];
  entityUncertain: boolean;
  clarificationQuestion: string | null;
  uncertainEntities: string[];
};

const BRAND_PHONETIC_RULES: Array<{
  pattern: RegExp;
  replacement: string;
  reason: string;
}> = [
  { pattern: /\b(?:blink\s+it|blin\s+kit|blinket|blinked)\b/gi, replacement: "Blinkit", reason: "Indian quick-commerce marketplace brand" },
  { pattern: /\b(?:zep\s*to|zeptoo|jhep\s*to)\b/gi, replacement: "Zepto", reason: "Indian quick-commerce marketplace brand" },
  { pattern: /\b(?:swigi|swiggy\s+insta\s*mart|insta\s+mart)\b/gi, replacement: "Swiggy Instamart", reason: "Indian quick-commerce marketplace brand" },
  { pattern: /\b(?:zomatto|jomato)\b/gi, replacement: "Zomato", reason: "Indian marketplace brand" },
  { pattern: /\b(?:big\s+basket|bigbasket)\b/gi, replacement: "BigBasket", reason: "Indian grocery marketplace brand" },
  { pattern: /\b(?:flip\s*kart|flip\s*card)\b/gi, replacement: "Flipkart", reason: "Indian e-commerce marketplace brand" },
  { pattern: /\b(?:meesho|misho)\b/gi, replacement: "Meesho", reason: "Indian e-commerce marketplace brand" },
  { pattern: /\b(?:india\s+mart|indiamart)\b/gi, replacement: "IndiaMART", reason: "Indian B2B supplier marketplace" },
  { pattern: /\b(?:phone\s+pay|phonepay|phon\s*pe)\b/gi, replacement: "PhonePe", reason: "Indian UPI payment brand" },
  { pattern: /\b(?:pay\s*tm|pay\s+t\s*m)\b/gi, replacement: "Paytm", reason: "Indian UPI payment brand" },
  { pattern: /\b(?:g\s*pay|google\s+pay)\b/gi, replacement: "GPay", reason: "Indian UPI payment brand" },
  { pattern: /\b(?:fevi\s+col|fevicol)\b/gi, replacement: "Fevicol", reason: "Indian industrial adhesive brand" },
  { pattern: /\b(?:dry\s+wall)\b/gi, replacement: "drywall", reason: "Factory screw product terminology" },
];

// Explicit marketplace / quick-commerce cues that safely disambiguate "blanket" -> "Blinkit"
const MARKETPLACE_CUE_RE =
  /\b(?:delivery|rider|app|online|grocery|grocer|quick\s*commerce|zepto|swiggy|zomato|instamart|bigbasket|dispatch\s+app|platform|blinkit|payout|settlement)\b/i;

// Explicit textile / physical-product cues that confirm literal "blanket" (never rewrite!)
const TEXTILE_CUE_RE =
  /\b(?:cotton|wool|woolen|winter|quilt|rajai|kambal|bed|bedsheet|kapda|cloth|fabric|textile|pcs?|pieces?|meter|mtr|bale|blankets)\b/i;

const AMOUNT_CUE_RE = /(?:₹|rs\.?|inr|rupaye|rupees?|रुपये|रुपए)\s*(\d+(?:\.\d+)?)|(\d+(?:\.\d+)?)\s*(?:₹|rs\.?|inr|rupaye|rupees?|रुपये|रुपए)/i;

/**
 * Context-aware vocabulary normalization for Indian brands, marketplaces, and factory terms.
 * - Preserves the original raw transcript unchanged.
 * - Never globally replaces "blanket" with "Blinkit".
 * - When "blanket" appears in an ambiguous order phrase without marketplace or textile cues,
 *   flags entityUncertain=true and asks the staff member for clarification while preserving amount.
 */
export function normalizeTranscriptWithVocabulary(rawInput: string | null | undefined): VocabularyNormalizationResult {
  const rawTranscript = String(rawInput ?? "").trim();
  if (!rawTranscript) {
    return {
      rawTranscript: "",
      normalizedTranscript: "",
      corrections: [],
      entityUncertain: false,
      clarificationQuestion: null,
      uncertainEntities: [],
    };
  }

  let normalized = rawTranscript;
  const corrections: VocabularyCorrection[] = [];
  const uncertainEntities: string[] = [];
  let entityUncertain = false;
  let clarificationQuestion: string | null = null;

  for (const rule of BRAND_PHONETIC_RULES) {
    normalized = normalized.replace(rule.pattern, (match) => {
      if (match !== rule.replacement) {
        corrections.push({ from: match, to: rule.replacement, reason: rule.reason });
      }
      return rule.replacement;
    });
  }

  // Context-aware handling for "blanket" vs "Blinkit"
  if (/\bblanket\b/i.test(normalized)) {
    const hasTextileCue = TEXTILE_CUE_RE.test(normalized);
    const hasMarketplaceCue = MARKETPLACE_CUE_RE.test(normalized);
    const hasOrderOrPaymentCue = /\b(?:order|payment|paisa|paise|bill|invoice|receipt|received|mila|aaya|paid)\b/i.test(normalized);

    if (hasMarketplaceCue && !hasTextileCue) {
      normalized = normalized.replace(/\bblanket\b/gi, (match) => {
        corrections.push({
          from: match,
          to: "Blinkit",
          reason: "Marketplace/delivery context disambiguates phonetic transcription",
        });
        return "Blinkit";
      });
    } else if (!hasTextileCue && hasOrderOrPaymentCue) {
      // Do NOT guess! Preserve exact raw transcript and ask staff to clarify.
      entityUncertain = true;
      uncertainEntities.push("blanket_vs_blinkit");
      const amtMatch = normalized.match(AMOUNT_CUE_RE);
      const amtVal = amtMatch ? (amtMatch[1] ?? amtMatch[2]) : null;
      const amtNote = amtVal ? ` (amount ₹${amtVal} saved as pending)` : "";
      clarificationQuestion = `Did you mean a Blinkit order or a physical blanket order?${amtNote}`;
    }
    // If hasTextileCue is true, keep "blanket" untouched with zero uncertainty.
  }

  return {
    rawTranscript,
    normalizedTranscript: normalized,
    corrections,
    entityUncertain,
    clarificationQuestion,
    uncertainEntities,
  };
}
