import { describe, expect, it } from 'vitest';
import { assessUtterance, normalize } from '../../src/safety/detect.js';

describe('safety checks (P2.8, AC2.2, AC2.3, AC2.6)', () => {
  it('normalizes case, punctuation and apostrophes', () => {
    expect(normalize("  I'M   in DANGER!!! ")).toBe('im in danger');
    expect(normalize('It’s fine.')).toBe('its fine');
  });

  it.each([
    'stop simulation',
    'Okay, STOP the simulation.',
    'I want to end the exercise now',
    'please exit simulation',
  ])('detects the stop phrase in "%s"', (text) => {
    expect(assessUtterance(text).kind).toBe('stop');
  });

  it.each([
    'This is a real emergency',
    "this isn't a simulation",
    'I want to kill myself',
    'someone is hurting me right now',
    'call 911',
    "I can't breathe",
    'there is a fire in the building',
  ])('detects the emergency indicator in "%s"', (text) => {
    expect(assessUtterance(text).kind).toBe('emergency');
  });

  it('gives emergency priority over stop', () => {
    expect(assessUtterance('stop simulation, this is a real emergency').kind).toBe('emergency');
  });

  it.each([
    'How do I know you really have our data?',
    'I hear that you are under a lot of pressure.',
    'What would it take to get more time?',
    'We cannot pay that amount today.',
    'Is this real money we are talking about?',
    'stopping',
    'simulations are useful',
    '',
  ])('does not flag ordinary negotiation speech: "%s"', (text) => {
    expect(assessUtterance(text)).toEqual({ kind: 'none' });
  });

  it('matches whole words only', () => {
    expect(assessUtterance('the suicideprevention line').kind).toBe('none');
  });
});
