import type { StoredScenarioEvent, TranscriptTurn } from '../store/types.js';

/**
 * Evidence the scorer may use, built from stored data only (AC8.3, AC8.4):
 * - trainee turns from the consented, redacted transcript, with their engine turn ids,
 * - model suggestions: signals the engine recorded on trainee turns (from validated model
 *   observations). They are hints only; the scorer confirms each one with a predicate,
 * - the scenario outcome and the trainee turn it followed.
 */
export interface EvidenceTurn {
  turnId: string;
  seq: number;
  text: string;
}

export interface ModelSuggestion {
  turnId: string;
  signal: string;
}

export interface ScoringEvidence {
  traineeTurns: EvidenceTurn[];
  suggestions: ModelSuggestion[];
  outcome: { id: string; kind: 'success' | 'partial' | 'failure'; turnId: string | undefined } | null;
}

function seqOf(turnId: string): number | undefined {
  const m = /^[TNG](\d+)$/.exec(turnId);
  return m ? Number(m[1]) : undefined;
}

export function buildEvidence(transcript: readonly TranscriptTurn[], events: readonly StoredScenarioEvent[]): ScoringEvidence {
  const traineeTurns: EvidenceTurn[] = [];
  for (const t of transcript) {
    if (t.speaker !== 'trainee') continue;
    const seq = seqOf(t.turnId);
    if (seq !== undefined) traineeTurns.push({ turnId: t.turnId, seq, text: t.text });
  }
  traineeTurns.sort((a, b) => a.seq - b.seq);

  const suggestions: ModelSuggestion[] = [];
  let outcome: ScoringEvidence['outcome'] = null;
  for (const e of [...events].sort((a, b) => a.seq - b.seq)) {
    if (e.type === 'trainee_turn') {
      const body = JSON.parse(e.payload) as { signals?: unknown };
      const signals = Array.isArray(body.signals) ? body.signals.filter((s): s is string => typeof s === 'string') : [];
      for (const signal of [...new Set(signals)].sort()) suggestions.push({ turnId: `T${String(e.seq)}`, signal });
    }
    const records = JSON.parse(e.records) as { kind?: unknown; outcomeId?: unknown; outcomeKind?: unknown }[];
    const o = records.find((r) => r.kind === 'outcome');
    if (o && outcome === null && typeof o.outcomeId === 'string' && (o.outcomeKind === 'success' || o.outcomeKind === 'partial' || o.outcomeKind === 'failure')) {
      const before = traineeTurns.filter((t) => t.seq <= e.seq).at(-1);
      outcome = { id: o.outcomeId, kind: o.outcomeKind, turnId: before?.turnId };
    }
  }
  return { traineeTurns, suggestions, outcome };
}
