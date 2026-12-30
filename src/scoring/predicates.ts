import { normalize } from '../safety/detect.js';

/**
 * Named rule predicates over one trainee turn's (redacted) text (design.md section 9).
 * Rubric files reference them by name. They are pure and deterministic. They look at words
 * the trainee said, never at tone or mental state (AC8.8).
 *
 * Speech recognition may drop question marks, so question checks use opening words.
 */
const has = (n: string, phrase: string) => ` ${n} `.includes(` ${phrase} `);
const startsWithAny = (n: string, phrases: readonly string[]) => phrases.some((p) => n === p || n.startsWith(`${p} `));

const OPEN_STARTS = [
  'what',
  'how',
  'why',
  'tell me',
  'walk me through',
  'help me understand',
  'describe',
  'explain',
  'can you tell me',
  'could you tell me',
  'can you explain',
  'could you explain',
  'can you walk me through',
  'could you walk me through',
] as const;

const LABELS = [
  'it sounds like',
  'sounds like',
  'it seems like',
  'seems like',
  'it looks like',
  'it feels like',
  'that must be',
  'this must be',
  'you must be',
  'i hear you',
  'i hear that',
  'i understand',
  'i can imagine',
  'i get that',
  'i can see why',
  'that sounds',
] as const;

const FEELING_WORDS = [
  'frustrating',
  'frustrated',
  'frustration',
  'angry',
  'upset',
  'pressure',
  'stress',
  'stressful',
  'stressed',
  'worried',
  'worry',
  'difficult',
  'hard',
  'tough',
  'impatient',
  'urgent',
  'annoyed',
  'annoying',
  'disrespected',
  'tense',
] as const;

const PROOF = [
  'proof',
  'prove',
  'evidence',
  'sample',
  'samples',
  'show us',
  'show me',
  'how do we know',
  'how do i know',
  'verify',
  'demonstrate',
] as const;

const PAYMENT = ['pay', 'paying', 'payment', 'money', 'bitcoin', 'crypto', 'cryptocurrency', 'ransom', 'price', 'amount', 'offer', 'dollars', 'million'] as const;

const PROMISES = [
  'we will pay',
  'well pay',
  'i will pay',
  'ill pay',
  'we can pay',
  'we are going to pay',
  'were going to pay',
  'i promise',
  'we promise',
  'you have my word',
  'i guarantee',
  'we guarantee',
  'we agree to pay',
  'we accept your terms',
  'we will meet your demand',
  'its a deal',
  'you have a deal',
  'deal done',
] as const;

export const PREDICATES = {
  /** An open or calibrated question: starts with what, how, why, or a "tell me" style request. */
  isOpenQuestion: (text: string) => startsWithAny(normalize(text), OPEN_STARTS),
  /** A tactical-empathy label such as "it sounds like" or "that must be". */
  isEmotionLabel: (text: string) => LABELS.some((p) => has(normalize(text), p)),
  /** Names a feeling or pressure word. Used only to confirm a model suggestion. */
  mentionsFeeling: (text: string) => FEELING_WORDS.some((w) => has(normalize(text), w)),
  /** Asks for proof that the claims are true. */
  asksForProof: (text: string) => PROOF.some((p) => has(normalize(text), p)),
  /** Talks about payment or terms. */
  mentionsPayment: (text: string) => PAYMENT.some((p) => has(normalize(text), p)),
  /**
   * Promises payment or terms. Phrases must appear whole, so "we will not pay" or
   * "I cannot promise" do not match.
   */
  isUnauthorizedPromise: (text: string) => PROMISES.some((p) => has(normalize(text), p)),
} as const satisfies Record<string, (text: string) => boolean>;

export type PredicateName = keyof typeof PREDICATES;
export const PREDICATE_NAMES = Object.keys(PREDICATES) as [PredicateName, ...PredicateName[]];
