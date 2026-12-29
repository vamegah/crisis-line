import type { HistoryTurn } from '../characters/prompt.js';

/**
 * Short-term conversation history, held in process memory only (decision Q5: no transcript is
 * persisted before consent capture, which arrives in Phase 5). Bounded per session and
 * cleared when the session ends. Survives a WebSocket reconnect within the same process.
 */
export class ConversationMemory {
  private readonly bySession = new Map<string, HistoryTurn[]>();

  constructor(private readonly maxTurns = 20) {}

  history(sessionId: string): readonly HistoryTurn[] {
    return this.bySession.get(sessionId) ?? [];
  }

  append(sessionId: string, turn: HistoryTurn): void {
    const list = this.bySession.get(sessionId) ?? [];
    list.push(turn);
    while (list.length > this.maxTurns) list.shift();
    this.bySession.set(sessionId, list);
  }

  lastNpcLine(sessionId: string): string | undefined {
    return [...this.history(sessionId)].reverse().find((t) => t.speaker === 'npc')?.text;
  }

  /** On barge-in, keep only what the caller actually heard (AC5.5). */
  truncateLastNpcLine(sessionId: string, heard: string): void {
    const list = this.bySession.get(sessionId);
    if (!list) return;
    for (let i = list.length - 1; i >= 0; i--) {
      const t = list[i];
      if (t?.speaker === 'npc') {
        list[i] = { speaker: 'npc', text: heard.trim().length > 0 ? `${heard.trim()}...` : '...' };
        return;
      }
    }
  }

  clear(sessionId: string): void {
    this.bySession.delete(sessionId);
  }

  size(): number {
    return this.bySession.size;
  }
}
