import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_PERSONA_DIR, loadPersonaDirectory, PersonaValidationError } from '../../src/characters/persona.js';
import { makePersonas, makeRegistry, makeRubrics, testCallSid } from '../helpers.js';
import { postSigned, startHarness, TENANT, voiceBody, type Harness } from './harness.js';

/** G8: distinct voice per character, shipped as scenario version 1.1.0. */
let current: Harness | undefined;
let dir: string | undefined;
afterEach(async () => {
  await current?.built.app.close();
  current = undefined;
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

const V11 = { DEFAULT_SCENARIO_VERSION: '1.1.0' };

describe('versioned persona files (G8)', () => {
  it('loads both scenario versions; only 1.1.0 sets voices, from Twilio\'s Google voice list', () => {
    const personas = makePersonas();
    expect(personas.get('harbor-freight-ransomware', '1.0.0', 'mara-voss')?.voice).toEqual({});
    expect(personas.get('harbor-freight-ransomware', '1.1.0', 'mara-voss')?.voice).toEqual({ ttsProvider: 'Google', voice: 'en-US-Neural2-F', language: 'en-US' });
    expect(personas.get('harbor-freight-ransomware', '1.1.0', 'dale-pruitt')?.voice).toEqual({ ttsProvider: 'Google', voice: 'en-US-Neural2-D', language: 'en-US' });
  });

  it('the two characters of one scenario never share a voice', () => {
    const personas = makePersonas();
    for (const def of makeRegistry().list()) {
      const voices = def.characters.map((c) => personas.get(def.id, def.version, c.id)?.voice.voice).filter((v) => v !== undefined);
      expect(new Set(voices).size, `${def.id}@${def.version}`).toBe(voices.length);
    }
  });

  it('rejects a duplicate persona for one scenario version and a file name that does not match', () => {
    dir = mkdtempSync(join(tmpdir(), 'crisisline-personas-'));
    for (const f of ['mara-voss.json', 'dale-pruitt.json', 'mara-voss@1.1.0.json', 'dale-pruitt@1.1.0.json']) copyFileSync(join(DEFAULT_PERSONA_DIR, f), join(dir, f));
    const raw = readFileSync(join(DEFAULT_PERSONA_DIR, 'mara-voss@1.1.0.json'), 'utf8');
    writeFileSync(join(dir, 'mara-voss@9.9.9.json'), raw);
    try {
      loadPersonaDirectory(makeRegistry(), dir);
      throw new Error('expected failure');
    } catch (e) {
      expect(e).toBeInstanceOf(PersonaValidationError);
      const msg = String((e as PersonaValidationError).issues);
      expect(msg).toMatch(/mara-voss@9\.9\.9\.json: file name must be/);
      expect(msg).toMatch(/duplicate persona for harbor-freight-ransomware@1\.1\.0#mara-voss/);
    }
  });

  it('scores 1.1.0 sessions with the matching rubric version', () => {
    expect(makeRubrics().forScenario('harbor-freight-ransomware', '1.1.0')?.version).toBe('1.1.0');
    expect(makeRubrics().forScenario('harbor-freight-ransomware', '1.0.0')?.version).toBe('1.0.0');
  });
});

describe('voices in TwiML (G8)', () => {
  it('opens with Mara\'s voice and connects Dale with his own voice after a handoff', async () => {
    const h = await startHarness(V11);
    current = h;
    const callSid = testCallSid(1);
    const voice = await postSigned(h, '/voice', voiceBody(callSid, '+12065550141'));
    expect(voice.body).toContain('ttsProvider="Google"');
    expect(voice.body).toContain('voice="en-US-Neural2-F"');
    expect(voice.body).toContain('language="en-US"');

    const session = await h.repo.findByCallSid(TENANT, callSid);
    if (!session) throw new Error('no session');
    expect(session.scenarioVersion).toBe('1.1.0');
    await h.built.sessions.attachConnection(TENANT, { callSid, relaySessionId: 'VX1', reconnect: false });
    h.model.reply({ speech: 'Talk.' });
    await h.built.dialogue.handleTurn(TENANT, session, 'Hello.');
    h.model.reply({ speech: 'Go on.', observations: [{ signal: 'acknowledged-emotion', quote: 'i hear you' }] });
    await h.built.dialogue.handleTurn(TENANT, session, 'I hear you.');
    const r = await h.built.dialogue.handleTurn(TENANT, session, 'Can I speak to your boss?');
    if (!r.handoff) throw new Error('expected handoff');
    await h.built.sessions.beginHandoff(TENANT, session.id, r.handoff.handoffId);
    const action = await postSigned(h, '/voice/action', {
      AccountSid: 'ACXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX',
      CallSid: callSid,
      CallStatus: 'in-progress',
      SessionId: 'VX1',
      SessionStatus: 'ended',
      HandoffData: r.handoff.handoffData,
    });
    expect(action.body).toContain('voice="en-US-Neural2-D"');
    expect(action.body).not.toContain('en-US-Neural2-F');
  });

  it('version 1.0.0 keeps the default voice', async () => {
    const h = await startHarness();
    current = h;
    const voice = await postSigned(h, '/voice', voiceBody(testCallSid(1), '+12065550142'));
    expect(voice.body).not.toContain('voice=');
    expect(voice.body).not.toContain('ttsProvider=');
  });
});
