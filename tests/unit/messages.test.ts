import { describe, expect, it } from 'vitest';
import { OutboundValidationError, parseInbound, serializeOutbound } from '../../src/voice/messages.js';
import { FICTIONAL_CALLED, FICTIONAL_CALLER, testCallSid } from '../helpers.js';

/** Shapes follow the examples on Twilio's "Getting and sending WebSocket messages" page. */
const fixtures = {
  setup: {
    type: 'setup',
    sessionId: 'VX00000000000000000000000000000000',
    accountSid: 'ACXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX',
    parentCallSid: '',
    callSid: testCallSid(1),
    from: FICTIONAL_CALLER,
    to: FICTIONAL_CALLED,
    forwardedFrom: '',
    callType: 'PSTN',
    callerName: '',
    direction: 'inbound',
    callStatus: 'RINGING',
    customParameters: { correlationId: 'corr-1' },
  },
  reconnect: {
    type: 'setup',
    sessionId: 'VX00000000000000000000000000000000',
    callSid: testCallSid(1),
    connectionType: 'reconnect',
    reconnectAttempt: 1,
  },
  prompt: { type: 'prompt', voicePrompt: 'Hello there', lang: 'en-US', last: true },
  promptTurnState: { type: 'prompt', voicePrompt: 'Hel', last: false, turnState: 'interim' },
  interrupt: { type: 'interrupt', utteranceUntilInterrupt: 'Life is a complex set of', durationUntilInterruptMs: 460 },
  dtmf: { type: 'dtmf', digit: '1' },
  info: { type: 'info', name: 'configUpdated', value: { session: { ttsLanguage: 'es-ES' } } },
  error: { type: 'error', description: 'Invalid message received, code: 64107' },
};

describe('parseInbound (P1.4)', () => {
  it.each(Object.entries(fixtures))('parses the %s fixture', (_name, fixture) => {
    const r = parseInbound(JSON.stringify(fixture));
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.message.type).toBe(fixture.type);
  });

  it('keeps reconnect fields on setup', () => {
    const r = parseInbound(JSON.stringify(fixtures.reconnect));
    expect(r.ok && r.message.type === 'setup' && r.message.connectionType).toBe('reconnect');
  });

  it('reports invalid JSON', () => {
    expect(parseInbound('{not json')).toEqual({ ok: false, reason: 'invalid_json' });
  });

  it('reports unknown types without throwing', () => {
    expect(parseInbound(JSON.stringify({ type: 'mystery' }))).toEqual({
      ok: false,
      reason: 'unknown_type',
      type: 'mystery',
    });
    expect(parseInbound(JSON.stringify({ nope: 1 }))).toEqual({ ok: false, reason: 'unknown_type' });
  });

  it('reports known types with an invalid shape', () => {
    expect(parseInbound(JSON.stringify({ type: 'prompt' }))).toMatchObject({ ok: false, reason: 'invalid_shape' });
    expect(parseInbound(JSON.stringify({ type: 'setup', sessionId: 'x' }))).toMatchObject({
      ok: false,
      reason: 'invalid_shape',
    });
  });
});

describe('serializeOutbound (P1.4, AC1.6)', () => {
  it('serializes a valid text token message', () => {
    expect(JSON.parse(serializeOutbound({ type: 'text', token: 'Hi', last: true }))).toEqual({
      type: 'text',
      token: 'Hi',
      last: true,
    });
  });

  it('serializes an end message with handoffData', () => {
    const s = serializeOutbound({ type: 'end', handoffData: '{"reason":"done"}' });
    expect(JSON.parse(s)).toEqual({ type: 'end', handoffData: '{"reason":"done"}' });
  });

  it('rejects unknown fields instead of sending them', () => {
    expect(() => serializeOutbound({ type: 'text', token: 'Hi', extra: 1 })).toThrow(OutboundValidationError);
  });

  it('rejects unsupported message types and missing tokens', () => {
    expect(() => serializeOutbound({ type: 'play', source: 'x' })).toThrow(OutboundValidationError);
    expect(() => serializeOutbound({ type: 'text' })).toThrow(OutboundValidationError);
  });
});
