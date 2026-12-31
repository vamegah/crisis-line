import type { FastifyBaseLogger } from 'fastify';
import type { AssignmentService } from '../assignments/service.js';
import { verifyPin, PIN_ENTRY_DIGITS } from '../privacy/pin.js';
import {
  CONSENT_QUESTION,
  MENU_DEFAULT_MESSAGE,
  MENU_INTRO,
  MENU_RETRY_MESSAGE,
  PIN_ACCEPTED_MESSAGE,
  PIN_FAILED_MESSAGE,
  PIN_PROMPT,
  PIN_RETRY_MESSAGE,
  TRAINING_NOTICE,
} from '../safety/notices.js';
import type { SessionService } from '../simulation/session-service.js';
import type { PinRepository, SessionRecord, TenantContext } from '../store/types.js';
import type { MenuEntry } from '../tenancy/directory.js';
import type { FailureCounter } from './rate-limit.js';
import { buildGatherTwiml } from './twiml.js';

export type { MenuEntry } from '../tenancy/directory.js';

/**
 * Call setup before the simulation starts (G6 menu, G13 PIN; decision 0010):
 *
 *   notice (<Say>, cannot be cut off) -> optional PIN -> scenario menu -> Conversation Relay
 *
 * Steps are skipped when not needed. With PIN entry off, one menu entry and no single open
 * assignment, the call gets exactly the TwiML it got before G6: the notice and consent
 * question as the Relay welcome greeting. The tenant and its menu come with each call (G10).
 */
export const PIN_PATH = '/voice/pin';
export const MENU_PATH = '/voice/menu';
export const MAX_PIN_ATTEMPTS = 3;
export const MAX_MENU_ATTEMPTS = 3;
const PIN_TIMEOUT_S = 6;
const MENU_TIMEOUT_S = 5;

/** The tenant of the call and its phone menu (decision 0011). */
export interface CallContext {
  tenant: TenantContext;
  menu: readonly MenuEntry[];
}

export interface CallSetupDeps {
  publicBaseUrl: string;
  pinEntryEnabled: boolean;
  sessions: SessionService;
  pins: PinRepository;
  assignments: AssignmentService;
  /** Links a caller number to a trainee of the tenant (and auto-enrolls), as before G13. */
  traineeFor: (tenant: TenantContext, from: string | undefined) => Promise<string | undefined>;
  callerKeyFor: (from: string | undefined) => string | undefined;
  pinFailures: FailureCounter;
  /** Relay TwiML for the session with the given welcome greeting. */
  connect: (session: SessionRecord, greeting: string) => string;
  /** The training notice to speak (decision 0017 adds a sentence when past-call memory is on). */
  notice?: string;
}

export class CallSetup {
  private readonly notice: string;



  constructor(private readonly deps: CallSetupDeps) {
    this.notice = deps.notice ?? TRAINING_NOTICE;
  }


  /** Notice, then consent question: the Relay greeting when nothing was spoken before. */
  get openingGreeting(): string {
    return `${this.notice} ${CONSENT_QUESTION}`;
  }


  /** Whether calls ask for a PIN; then the trainee is not linked by number at the webhook. */
  get pinEntryEnabled(): boolean {
    return this.deps.pinEntryEnabled;
  }

  private url(path: string, attempt: number): string {
    return `${this.deps.publicBaseUrl}${path}?attempt=${String(attempt)}`;
  }

  private pinStep(sayBefore: string[], attempt: number): string {
    return buildGatherTwiml({
      sayBefore,
      prompt: attempt === 1 ? PIN_PROMPT : PIN_RETRY_MESSAGE,
      action: this.url(PIN_PATH, attempt),
      numDigits: PIN_ENTRY_DIGITS,
      timeoutSeconds: PIN_TIMEOUT_S,
    });
  }

  private menuStep(call: CallContext, sayBefore: string[], attempt: number): string {
    const options = call.menu.map((m, i) => `Press ${String(i + 1)} for ${m.title}.`).join(' ');
    return buildGatherTwiml({
      sayBefore,
      prompt: `${MENU_INTRO} ${options}`,
      action: this.url(MENU_PATH, attempt),
      numDigits: 1,
      timeoutSeconds: MENU_TIMEOUT_S,
    });
  }

  /** Failed PIN entries are counted per tenant and caller key. */
  private pinKey(call: CallContext, from: string | undefined): string {
    return `${call.tenant.tenantId}|${this.deps.callerKeyFor(from) ?? 'anonymous'}`;
  }

  /** First TwiML for a new (or repeated) voice webhook. `session` is CREATED. */
  async start(call: CallContext, session: SessionRecord, from: string | undefined, log: FastifyBaseLogger): Promise<string> {
    if (this.deps.pinEntryEnabled) {
      if (!this.deps.pinFailures.blocked(this.pinKey(call, from))) return this.pinStep([this.notice], 1);
      log.warn('pin entry skipped: too many failed attempts for this caller');
      return this.afterTrainee(call, session, await this.deps.traineeFor(call.tenant, from), 'caller_number', [this.notice], undefined);
    }
    return this.afterTrainee(call, session, session.traineeId, undefined, undefined, undefined);
  }

  /** Action of the PIN <Gather>. */
  async onPin(call: CallContext, session: SessionRecord, digits: string, attempt: number, from: string | undefined, log: FastifyBaseLogger): Promise<string> {
    if (digits === '') {
      return this.afterTrainee(call, session, await this.deps.traineeFor(call.tenant, from), 'caller_number', [], undefined);
    }
    const traineeId = await verifyPin(this.deps.pins, call.tenant, digits);
    if (traineeId !== undefined) {
      log.info('pin accepted');
      return this.afterTrainee(call, session, traineeId, 'pin', [], PIN_ACCEPTED_MESSAGE);
    }
    const key = this.pinKey(call, from);
    this.deps.pinFailures.record(key);
    log.warn({ attempt }, 'pin rejected');
    if (attempt < MAX_PIN_ATTEMPTS && !this.deps.pinFailures.blocked(key)) return this.pinStep([], attempt + 1);
    // Decision 0009 (Q16): after the last failure the call continues without a trainee link.
    return this.afterTrainee(call, session, undefined, undefined, [], PIN_FAILED_MESSAGE);
  }

  /** Action of the menu <Gather>. */
  async onMenu(call: CallContext, session: SessionRecord, digits: string, attempt: number): Promise<string> {
    const index = /^[1-9]$/.test(digits) ? Number(digits) - 1 : -1;
    const choice = call.menu[index];
    // The menu step always follows the spoken notice.
    if (choice) return this.finish(call, session, choice, session.traineeId, 'menu', undefined, []);
    if (attempt < MAX_MENU_ATTEMPTS) return this.menuStep(call, digits === '' ? [] : [MENU_RETRY_MESSAGE], attempt + 1);
    const first = call.menu[0];
    if (!first) throw new Error('scenario menu is empty');
    return this.finish(call, session, first, session.traineeId, 'menu_default', MENU_DEFAULT_MESSAGE, []);
  }

  /** A setup callback for a session that already started: answer again without changing anything. */
  repeat(session: SessionRecord): string {
    return this.deps.connect(session, CONSENT_QUESTION);
  }

  /**
   * Trainee is known (or deliberately unlinked). Picks the scenario: a single open assignment,
   * else the menu, else the only menu entry. `sayBefore` undefined means nothing was spoken yet.
   */
  private async afterTrainee(
    call: CallContext,
    session: SessionRecord,
    traineeId: string | undefined,
    linkReason: 'pin' | 'caller_number' | undefined,
    sayBefore: string[] | undefined,
    message: string | undefined,
  ): Promise<string> {
    let current = session;
    if (traineeId !== undefined && linkReason !== undefined && traineeId !== session.traineeId) {
      current =
        (await this.deps.sessions.applySetup(call.tenant, session.id, {
          scenarioId: session.scenarioId,
          scenarioVersion: session.scenarioVersion,
          traineeId,
          reason: linkReason,
        })) ?? session;
    }
    const open = traineeId === undefined ? [] : await this.deps.assignments.openForTrainee(call.tenant, traineeId);
    const [only] = open;
    if (only && open.length === 1) {
      return this.finish(call, current, { id: only.scenarioId, version: only.scenarioVersion }, traineeId, 'assignment', message, sayBefore);
    }
    if (call.menu.length > 1) {
      const before = [...(sayBefore ?? [this.notice]), ...(message === undefined ? [] : [message])];
      return this.menuStep(call, before, 1);
    }
    const first = call.menu[0];
    if (!first) throw new Error('scenario menu is empty');
    return this.finish(call, current, first, traineeId, 'default', message, sayBefore);
  }

  private async finish(
    call: CallContext,
    session: SessionRecord,
    scenario: { id: string; version: string },
    traineeId: string | undefined,
    reason: string,
    message: string | undefined,
    /** Undefined: nothing was spoken yet, so the notice goes in the Relay greeting. */
    sayBefore: string[] | undefined,
  ): Promise<string> {
    let current = session;
    const changed = scenario.id !== session.scenarioId || scenario.version !== session.scenarioVersion;
    if (changed || reason === 'assignment' || reason.startsWith('menu')) {
      current =
        (await this.deps.sessions.applySetup(call.tenant, session.id, {
          scenarioId: scenario.id,
          scenarioVersion: scenario.version,
          traineeId,
          reason,
        })) ?? session;
    }
    // Nothing spoken yet: unchanged pre-G6 greeting (notice, then consent question).
    if (sayBefore === undefined) return this.deps.connect(current, message === undefined ? this.openingGreeting : `${message} ${this.openingGreeting}`);
    const spoken = [...sayBefore, ...(message === undefined ? [] : [message])];
    // The notice was already spoken by <Say>; Relay asks for consent. Messages go in the greeting.
    const prefix = spoken.filter((t) => t !== this.notice);
    const notice = spoken.includes(this.notice) ? [this.notice] : [];
    return this.deps.connect(current, [...notice, ...prefix, CONSENT_QUESTION].join(' '));
  }
}
