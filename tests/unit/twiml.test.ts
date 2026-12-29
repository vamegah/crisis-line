import { describe, expect, it } from 'vitest';
import { TRAINING_NOTICE } from '../../src/safety/notices.js';
import { buildConversationRelayTwiml, escapeXmlAttr } from '../../src/voice/twiml.js';
import { makeConfig } from '../helpers.js';

describe('buildConversationRelayTwiml (P1.6, AC1.1, AC1.9, AC2.1)', () => {
  it('connects to the wss URL with the training notice as greeting', () => {
    const xml = buildConversationRelayTwiml({
      websocketUrl: 'wss://crisisline.test/relay',
      welcomeGreeting: TRAINING_NOTICE,
      relay: makeConfig().relay,
      parameters: { correlationId: 'corr-1' },
    });
    expect(xml).toMatch(/^<\?xml version="1.0" encoding="UTF-8"\?><Response><Connect><ConversationRelay /);
    expect(xml).toContain('url="wss://crisisline.test/relay"');
    expect(xml).toContain(`welcomeGreeting="${escapeXmlAttr(TRAINING_NOTICE)}"`);
    expect(xml).toContain('welcomeGreetingInterruptible="none"');
    expect(xml).toContain('applicationReconnect="true"');
    expect(xml).toContain('<Parameter name="correlationId" value="corr-1"/>');
    // Unconfigured voice settings are omitted so Twilio defaults apply.
    expect(xml).not.toContain('voice=');
    expect(xml).not.toContain('ttsProvider=');
    expect(xml).not.toContain('interruptSensitivity=');
  });

  it('emits configured voice and turn-taking settings', () => {
    const relay = makeConfig({
      TTS_PROVIDER: 'Google',
      TTS_VOICE: 'test-voice',
      CR_LANGUAGE: 'en-US',
      CR_INTERRUPT_SENSITIVITY: 'high',
      CR_IGNORE_BACKCHANNEL: 'true',
      CR_TURN_DETECTION: 'true',
      CR_TURN_MIN_SILENCE_MS: '700',
    }).relay;
    const xml = buildConversationRelayTwiml({ websocketUrl: 'wss://x/relay', welcomeGreeting: 'hi', relay, parameters: {} });
    for (const attr of [
      'ttsProvider="Google"',
      'voice="test-voice"',
      'language="en-US"',
      'interruptSensitivity="high"',
      'ignoreBackchannel="true"',
      'turnDetection="true"',
      'turnMinSilence="700"',
    ]) {
      expect(xml).toContain(attr);
    }
  });

  it('escapes attribute values', () => {
    expect(escapeXmlAttr(`a&b<c>"d"'e'`)).toBe('a&amp;b&lt;c&gt;&quot;d&quot;&apos;e&apos;');
  });

  it('training notice states simulation, not an emergency service, and how to stop', () => {
    expect(TRAINING_NOTICE).toMatch(/training simulation/i);
    expect(TRAINING_NOTICE).toMatch(/not an emergency service/i);
    expect(TRAINING_NOTICE).toMatch(/local emergency number/i);
    expect(TRAINING_NOTICE).toMatch(/stop simulation/i);
  });
});
