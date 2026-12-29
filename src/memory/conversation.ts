import type { HistoryTurn } from '../characters/prompt.js';

/**
 * Short-term conversation history for prompts, held in process memory. Bounded per session and
 * cleared when the session ends. Survives a WebSocket reconnect within the same process; after
 * a restart it is reloaded from the consented transcript (P5.2). Never shared across sessions
 * (AC7.6).
 */
export class ConversationMemory {
  private readonly bySession = new Map<string, HistoryTurn[]>();
  private readonly droppedBySession = new Map<string, number>();

  constructor(private readonly maxTurns = 20) {}

  history(sessionId: string): readonly HistoryTurn[] {
    return this.bySession.get(sessionId) ?? [];
  }

  has(sessionId: string): boolean {
    return this.bySession.has(sessionId);
  }

  /** Turns that fell out of memory because the session is long. */
  dropped(sessionId: string): number {
    return this.droppedBySession.get(sessionId) ?? 0;
  }

  append(sessionId: string, turn: HistoryTurn): void {
    const list = this.bySession.get(sessionId) ?? [];
    list.push(turn);
    while (list.length > this.maxTurns) {
      list.shift();
      this.droppedBySession.set(sessionId, this.dropped(sessionId) + 1);
    }
    this.bySession.set(sessionId, list);
  }

  /** Replaces the history, keeping the most recent turns (used to resume after a restart). */
  load(sessionId: string, turns: readonly HistoryTurn[]): void {
    const kept = turns.slice(-this.maxTurns);
    this.bySession.set(sessionId, [...kept]);
    this.droppedBySession.set(sessionId, turns.length - kept.length);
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
        list[i] = { ...t, text: heard.trim().length > 0 ? `${heard.trim()}...` : '...' };
        return;
      }
    }
  }

  clear(sessionId: string): void {
    this.bySession.delete(sessionId);
    this.droppedBySession.delete(sessionId);
  }

  size(): number {
    return this.bySession.size;
  }
}
