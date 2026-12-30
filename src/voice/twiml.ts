import type { AppConfig } from '../config/env.js';

/**
 * Builds <Connect><ConversationRelay> TwiML.
 * Attribute names and allowed values: https://www.twilio.com/docs/voice/twiml/connect/conversationrelay
 * (accessed 2026-12-29). Optional voice settings are omitted when not configured, so Twilio
 * defaults apply rather than values we have not verified.
 */
export function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export interface RelayTwimlInput {
  websocketUrl: string;
  welcomeGreeting: string;
  relay: AppConfig['relay'];
  parameters: Record<string, string>;
  /** <Connect action> URL that Twilio requests when the Relay session ends (verified in onboarding docs). */
  actionUrl?: string;
}

export function buildConversationRelayTwiml(input: RelayTwimlInput): string {
  const { relay } = input;
  const attrs: [string, string | undefined][] = [
    ['url', input.websocketUrl],
    ['welcomeGreeting', input.welcomeGreeting],
    ['welcomeGreetingInterruptible', relay.welcomeGreetingInterruptible],
    ['applicationReconnect', String(relay.applicationReconnect)],
    ['language', relay.language],
    ['ttsProvider', relay.ttsProvider],
    ['voice', relay.voice],
    ['interruptSensitivity', relay.interruptSensitivity],
    ['ignoreBackchannel', relay.ignoreBackchannel === undefined ? undefined : String(relay.ignoreBackchannel)],
    ['turnDetection', relay.turnDetection === undefined ? undefined : String(relay.turnDetection)],
    ['turnMinSilence', relay.turnMinSilenceMs === undefined ? undefined : String(relay.turnMinSilenceMs)],
    // Needed for "press 1 to agree" consent (documented attribute, see integration-evidence.md).
    ['dtmfDetection', 'true'],
  ];
  const attrText = attrs
    .filter((a): a is [string, string] => a[1] !== undefined)
    .map(([k, v]) => `${k}="${escapeXmlAttr(v)}"`)
    .join(' ');
  const params = Object.entries(input.parameters)
    .map(([name, value]) => `<Parameter name="${escapeXmlAttr(name)}" value="${escapeXmlAttr(value)}"/>`)
    .join('');
  return (
    '<?xml version="1.0" encoding="UTF-8"?>' +
    `<Response><Connect${input.actionUrl === undefined ? '' : ` action="${escapeXmlAttr(input.actionUrl)}"`}>` +
    `<ConversationRelay ${attrText}>${params}</ConversationRelay></Connect></Response>`
  );
}

export interface GatherTwimlInput {
  /** Spoken before the <Gather>, so a key press cannot cut it off (the training notice). */
  sayBefore: readonly string[];
  /** Spoken inside the <Gather>; the caller may press keys while it plays. */
  prompt: string;
  /** Absolute action URL. */
  action: string;
  numDigits: number;
  timeoutSeconds: number;
}

/**
 * Key-press step for the PIN and the scenario menu (G6, G13). Attributes from
 * https://www.twilio.com/docs/voice/twiml/gather (accessed 2026-12-30): `input="dtmf"`,
 * `actionOnEmptyResult="true"` so Twilio requests the action URL even with no input, and
 * `finishOnKey="#"`. Twilio sends the keys as `Digits`, without the `#`.
 */
export function buildGatherTwiml(input: GatherTwimlInput): string {
  const says = input.sayBefore.map((t) => `<Say>${escapeXmlAttr(t)}</Say>`).join('');
  const attrs = [
    `input="dtmf"`,
    `action="${escapeXmlAttr(input.action)}"`,
    `method="POST"`,
    `numDigits="${String(input.numDigits)}"`,
    `finishOnKey="#"`,
    `timeout="${String(input.timeoutSeconds)}"`,
    `actionOnEmptyResult="true"`,
  ].join(' ');
  return `<?xml version="1.0" encoding="UTF-8"?><Response>${says}<Gather ${attrs}><Say>${escapeXmlAttr(input.prompt)}</Say></Gather></Response>`;
}

/** Ends the call, optionally after a spoken message. */
export function buildHangupTwiml(message?: string): string {
  const say = message === undefined ? '' : `<Say>${escapeXmlAttr(message)}</Say>`;
  return `<?xml version="1.0" encoding="UTF-8"?><Response>${say}<Hangup/></Response>`;
}

/** Spoken when the request is valid but the service cannot start a session. */
export function buildUnavailableTwiml(): string {
  return (
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<Response><Say>Sorry, the CrisisLine training simulator is unavailable right now. Please try again later.</Say><Hangup/></Response>'
  );
}
