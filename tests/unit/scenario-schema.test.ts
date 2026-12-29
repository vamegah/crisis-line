import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadScenarioDirectory } from '../../src/scenarios/registry.js';
import { parseScenario, ScenarioValidationError } from '../../src/scenarios/schema.js';
import { demoScenario } from '../helpers.js';

function issuesFor(mutate: (d: Record<string, unknown>) => void): string[] {
  const raw = structuredClone(demoScenario()) as unknown as Record<string, unknown>;
  mutate(raw);
  try {
    parseScenario(raw, 'test');
  } catch (e) {
    if (e instanceof ScenarioValidationError) return e.issues;
    throw e;
  }
  return [];
}

type Mutable = Record<string, unknown> & { [k: string]: unknown };
const list = (d: Mutable, key: string) => d[key] as Mutable[];

describe('scenario schema (P2.1, AC3.1, AC3.2)', () => {
  it('the demo scenario is valid and versioned', () => {
    const d = demoScenario();
    expect(d.id).toBe('harbor-freight-ransomware');
    expect(d.version).toBe('1.0.0');
    expect(d.fictional).toBe(true);
    expect(d.learningObjectives.length).toBeGreaterThanOrEqual(3);
  });

  it('rejects missing fields and bad versions with paths', () => {
    const issues = issuesFor((d) => {
      delete d.title;
      d.version = '1.0';
    });
    expect(issues.some((i) => i.startsWith('title:'))).toBe(true);
    expect(issues.some((i) => i.startsWith('version:'))).toBe(true);
  });

  it('requires the fictional attestation', () => {
    expect(issuesFor((d) => { d.fictional = false; })[0]).toMatch(/^fictional:/);
  });

  it('rejects unknown fields', () => {
    expect(issuesFor((d) => { d.extra = 1; })[0]).toMatch(/Unrecognized key/i);
  });

  it('reports unknown references with exact paths', () => {
    const issues = issuesFor((d) => {
      const t = list(d, 'transitions');
      (t[1] as Mutable).to = 'nowhere';
      (list(d, 'rules')[0] as Mutable).when = { signal: 'mind-reading' };
      (list(d, 'facts')[0] as Mutable).knownBy = ['ghost'];
    });
    expect(issues).toContain('transitions[1].to: unknown stage "nowhere"');
    expect(issues).toContain('rules[0].when.signal: unknown signal "mind-reading"');
    expect(issues).toContain('facts[0].knownBy[0]: unknown character "ghost"');
  });

  it('rejects duplicate ids', () => {
    const issues = issuesFor((d) => {
      const stages = list(d, 'stages');
      stages.push({ ...(stages[0] as Mutable) });
    });
    expect(issues).toContain('stages: duplicate id "introduction"');
  });

  it('requires a disclosure condition on hidden facts and forbids one on known facts', () => {
    const issues = issuesFor((d) => {
      const facts = list(d, 'facts');
      delete (facts[3] as Mutable).disclosure;
      (facts[0] as Mutable).disclosure = { always: true };
    });
    expect(issues).toContain('facts[3].disclosure: required for hidden facts');
    expect(issues).toContain('facts[0].disclosure: not allowed for known facts');
  });

  it('forbids transitions out of terminal stages', () => {
    const issues = issuesFor((d) => {
      list(d, 'transitions').push({ id: 'zombie', from: ['resolved'], to: 'negotiation', when: { always: true }, reason: 'x' });
    });
    expect(issues).toContain('transitions[6].from[0]: terminal stage "resolved" cannot have outgoing transitions');
  });

  it('requires a final catch-all outcome', () => {
    const issues = issuesFor((d) => {
      list(d, 'outcomes').pop();
    });
    expect(issues.some((i) => i.includes('the last outcome must be {"always": true}'))).toBe(true);
  });

  it('checks variable ranges', () => {
    const issues = issuesFor((d) => {
      (list(d, 'variables')[0] as Mutable).initial = 99;
    });
    expect(issues).toContain('variables[0].initial: outside min..max');
  });
});

describe('scenario directory loader (P2.1)', () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  function writeScenario(folder: string, file: string, body: unknown): void {
    if (!dir) dir = mkdtempSync(join(tmpdir(), 'crisisline-scenarios-'));
    mkdirSync(join(dir, folder), { recursive: true });
    writeFileSync(join(dir, folder, file), JSON.stringify(body));
  }

  it('loads valid files keyed by id and version', () => {
    writeScenario('harbor-freight-ransomware', '1.0.0.json', demoScenario());
    writeScenario('harbor-freight-ransomware', '1.1.0.json', { ...demoScenario(), version: '1.1.0' });
    const reg = loadScenarioDirectory(dir);
    expect(reg.get('harbor-freight-ransomware', '1.0.0')?.version).toBe('1.0.0');
    expect(reg.get('harbor-freight-ransomware', '1.1.0')?.version).toBe('1.1.0');
    expect(reg.get('harbor-freight-ransomware', '2.0.0')).toBeUndefined();
  });

  it('fails the whole load when one file is invalid or misnamed', () => {
    writeScenario('harbor-freight-ransomware', '1.0.0.json', demoScenario());
    writeScenario('harbor-freight-ransomware', '9.9.9.json', demoScenario());
    writeScenario('other-name', '1.0.0.json', demoScenario());
    try {
      loadScenarioDirectory(dir);
      expect.unreachable();
    } catch (e) {
      const issues = (e as ScenarioValidationError).issues;
      expect(issues).toContain('harbor-freight-ransomware/9.9.9.json: version "1.0.0" does not match file name');
      expect(issues).toContain('other-name/1.0.0.json: id "harbor-freight-ransomware" does not match folder name');
    }
  });
});
