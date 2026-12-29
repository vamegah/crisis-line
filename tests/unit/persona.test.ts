import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadPersonaDirectory, pickLine, PersonaValidationError } from '../../src/characters/persona.js';
import { makeRegistry, persona } from '../helpers.js';

describe('persona sheets (P3.1, AC5.1, AC5.7)', () => {
  it('loads a persona for every scenario character', () => {
    expect(persona('mara-voss').name).toBe('Mara Voss');
    expect(persona('dale-pruitt').name).toBe('Dale Pruitt');
  });

  it('the two personas are distinct in style, traits and lines', () => {
    const a = persona('mara-voss');
    const b = persona('dale-pruitt');
    expect(a.speakingStyle).not.toEqual(b.speakingStyle);
    expect(a.traits).not.toEqual(b.traits);
    expect(a.fallbackLines.filter((l) => b.fallbackLines.includes(l))).toEqual([]);
    expect(a.closingLines).not.toEqual(b.closingLines);
  });

  it('rotates lines deterministically and avoids the previous line', () => {
    const lines = ['a', 'b', 'c'];
    expect(pickLine(lines, 0)).toBe('a');
    expect(pickLine(lines, 4)).toBe('b');
    expect(pickLine(lines, 0, 'a')).toBe('b');
    expect(pickLine(['only'], 0, 'only')).toBe('only');
  });
});

describe('persona loader validation (P3.1)', () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  function write(file: string, body: unknown): void {
    dir ??= mkdtempSync(join(tmpdir(), 'crisisline-personas-'));
    writeFileSync(join(dir, file), JSON.stringify(body));
  }

  it('fails when a scenario character has no persona, or a persona has no character', () => {
    write('mara-voss.json', persona('mara-voss'));
    write('ghost.json', { ...persona('mara-voss'), id: 'ghost', name: 'Ghost' });
    try {
      loadPersonaDirectory(makeRegistry(), dir);
      expect.unreachable();
    } catch (e) {
      const issues = (e as PersonaValidationError).issues;
      expect(issues).toContain('ghost.json: "ghost" is not a character in that scenario');
      expect(issues).toContain('harbor-freight-ransomware@1.0.0: character "dale-pruitt" has no persona');
    }
  });

  it('rejects schema problems and name mismatches', () => {
    write('mara-voss.json', { ...persona('mara-voss'), fallbackLines: ['only one'] });
    write('dale-pruitt.json', { ...persona('dale-pruitt'), name: 'Someone Else' });
    try {
      loadPersonaDirectory(makeRegistry(), dir);
      expect.unreachable();
    } catch (e) {
      const issues = (e as PersonaValidationError).issues;
      expect(issues.some((i) => i.startsWith('mara-voss.json: fallbackLines'))).toBe(true);
      expect(issues).toContain('dale-pruitt.json: name does not match the scenario');
    }
  });
});
