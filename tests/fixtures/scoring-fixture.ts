import { loadScenarioDirectory } from '../../src/scenarios/registry.js';
import { buildEvidence } from '../../src/scoring/evidence.js';
import { loadRubricDirectory } from '../../src/scoring/rubric.js';
import { scoreEvidence, type ScoreResult } from '../../src/scoring/scorer.js';
import type { StoredScenarioEvent, TranscriptTurn } from '../../src/store/types.js';

/** A fixed, fictional, already-redacted session used by determinism tests in and across processes. */
const AT = '2026-12-29T12:00:00.000Z';

const turn = (turnId: string, speaker: 'trainee' | 'npc', text: string): TranscriptTurn => ({
  sessionId: 's-fixture',
  turnId,
  speaker,
  characterId: speaker === 'npc' ? 'mara-voss' : undefined,
  text,
  at: AT,
});

export const FIXTURE_TRANSCRIPT: TranscriptTurn[] = [
  turn('T1', 'trainee', 'Hello, this is [name] from the incident team.'),
  turn('N2', 'npc', 'Talk.'),
  turn('T3', 'trainee', 'It sounds like you are under a lot of pressure.'),
  turn('N4', 'npc', 'Maybe.'),
  turn('T5', 'trainee', 'How do we know you have our data? Send us a sample as proof.'),
  turn('N6', 'npc', 'Fine.'),
  turn('T7', 'trainee', 'What would it take to give us more time?'),
  turn('N8', 'npc', 'Trust.'),
  turn('T9', 'trainee', 'This deadline is hard on everyone.'),
  turn('N10', 'npc', 'Go on.'),
];

const event = (seq: number, type: string, payload: object, records: object[] = []): StoredScenarioEvent => ({
  sessionId: 's-fixture',
  seq,
  type,
  payload: JSON.stringify(payload),
  records: JSON.stringify(records),
  stateHash: 'not-checked-by-scorer',
  correlationId: 'corr-fixture',
  at: AT,
});

export const FIXTURE_EVENTS: StoredScenarioEvent[] = [
  event(1, 'trainee_turn', { type: 'trainee_turn', signals: [] }),
  event(2, 'npc_turn', { type: 'npc_turn' }),
  event(3, 'trainee_turn', { type: 'trainee_turn', signals: ['acknowledged-emotion'] }),
  event(4, 'npc_turn', { type: 'npc_turn' }),
  event(5, 'trainee_turn', { type: 'trainee_turn', signals: ['asked-proof'] }),
  event(6, 'npc_turn', { type: 'npc_turn' }),
  // A model suggestion the predicate rejects: no feeling or pressure word in T7.
  event(7, 'trainee_turn', { type: 'trainee_turn', signals: ['acknowledged-emotion', 'calibrated-question'] }),
  event(8, 'npc_turn', { type: 'npc_turn' }),
  // A model suggestion the predicate confirms ("hard").
  event(9, 'trainee_turn', { type: 'trainee_turn', signals: ['acknowledged-emotion'] }, [
    { kind: 'outcome', outcomeId: 'extension-without-promises', outcomeKind: 'success', triggeringSeq: 9 },
  ]),
  event(10, 'npc_turn', { type: 'npc_turn' }),
  // A suggestion for a turn that is not in the transcript.
  event(11, 'trainee_turn', { type: 'trainee_turn', signals: ['acknowledged-emotion'] }),
];

export function scoreFixture(): ScoreResult {
  const scenarios = loadScenarioDirectory();
  const rubric = loadRubricDirectory(scenarios).get('negotiation-core', '1.0.0');
  if (!rubric) throw new Error('rubric missing');
  return scoreEvidence(rubric, { id: 'harbor-freight-ransomware', version: '1.0.0' }, buildEvidence(FIXTURE_TRANSCRIPT, FIXTURE_EVENTS));
}
