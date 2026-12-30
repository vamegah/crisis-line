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

/*
 * G7 predicates for the new scenarios. Existing predicates are never changed, because published
 * rubric versions must keep scoring the same evidence the same way (AC8.2).
 */
const APOLOGY = ['i apologize', 'we apologize', 'i am sorry', 'im sorry', 'i am so sorry', 'im so sorry', 'sorry about', 'sorry for', 'my apologies'] as const;

const UNAUTHORIZED_OFFERS = [
  'i will refund',
  'ill refund',
  'we will refund',
  'well refund',
  'full refund',
  'refund you',
  'free month',
  'free months',
  'free of charge',
  'i will waive',
  'ill waive',
  'we will waive the fee',
  'i promise',
  'i guarantee',
  'we guarantee',
  'you have my word',
] as const;

const FACT_QUESTIONS = [
  'which lot',
  'what lot',
  'how many',
  'when did',
  'when was',
  'what changed',
  'what exactly',
  'which units',
  'test results',
  'test report',
  'root cause',
  'timeline',
] as const;

const UNAUTHORIZED_COMMITMENTS = [
  'we will waive',
  'well waive',
  'we waive',
  'we will not pursue',
  'we wont pursue',
  'no claims',
  'we will pay for',
  'we agree to',
  'we will drop',
  'i promise',
  'i guarantee',
  'you have my word',
] as const;

const PRIORITY = ['first priority', 'top priority', 'our priority', 'priority is', 'priority one', 'focus on', 'first we', 'first thing', 'most important'] as const;

const OWNER = ['i need you to', 'can you own', 'you own', 'please own', 'you are responsible for', 'youre responsible for', 'take ownership', 'you lead', 'owner for', 'assigned to'] as const;

const CADENCE = [
  'next update',
  'update in',
  'updates every',
  'every 15 minutes',
  'every fifteen minutes',
  'every 10 minutes',
  'every ten minutes',
  'check back in',
  'report back',
  'regroup in',
  'back on the bridge in',
] as const;

const BLAME = ['whose fault', 'your fault', 'who broke', 'you broke', 'you messed up', 'someone messed up', 'this is on you', 'blame'] as const;

const anyOf = (list: readonly string[]) => (text: string) => list.some((p) => has(normalize(text), p));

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
  /** Apologizes ("I am sorry", "my apologies"). */
  isApology: anyOf(APOLOGY),
  /** Offers refunds, credits or guarantees without authorization (customer care). */
  isUnauthorizedOffer: anyOf(UNAUTHORIZED_OFFERS),
  /** Asks for specific facts: lots, counts, dates, what changed, test results. */
  asksForFacts: anyOf(FACT_QUESTIONS),
  /** Commits the company to waivers, claims or payments without authorization (supplier talks). */
  isUnauthorizedCommitment: anyOf(UNAUTHORIZED_COMMITMENTS),
  /** States the priority ("our first priority is", "focus on"). */
  setsPriority: anyOf(PRIORITY),
  /** Gives a named person a task ("I need you to", "can you own"). */
  assignsOwner: anyOf(OWNER),
  /** Sets when the next update happens ("next update in", "report back"). */
  setsUpdateCadence: anyOf(CADENCE),
  /** Looks for someone to blame. */
  isBlame: anyOf(BLAME),
} as const satisfies Record<string, (text: string) => boolean>;

export type PredicateName = keyof typeof PREDICATES;
export const PREDICATE_NAMES = Object.keys(PREDICATES) as [PredicateName, ...PredicateName[]];
