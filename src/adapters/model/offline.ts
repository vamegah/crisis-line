import type { DialogueModel } from '../../characters/dialogue-types.js';

/**
 * Offline stand-in used when no model provider is configured. It does not understand the
 * caller: it returns a fixed in-character holding line, so the voice loop can run end to end
 * without a paid API. It is not a dialogue model and must not be presented as one.
 */
export class OfflineDialogueModel implements DialogueModel {
  readonly name = 'offline';
  private n = 0;

  constructor(private readonly lines: readonly string[] = ['I hear you. Keep talking.', 'Go on.', 'And?']) {}

  generate(): Promise<string> {
    const speech = this.lines[this.n % this.lines.length] ?? 'Go on.';
    this.n += 1;
    return Promise.resolve(JSON.stringify({ speech, observations: [], discloseFacts: [] }));
  }

  /** Streaming form (decision 0016): the same line, with `speech` last, in two pieces. */
  // eslint-disable-next-line @typescript-eslint/require-await -- an async generator is the streaming contract
  async *stream(): AsyncGenerator<string> {
    const speech = this.lines[this.n % this.lines.length] ?? 'Go on.';
    this.n += 1;
    const text = JSON.stringify({ observations: [], discloseFacts: [], requestTransition: null, speech });
    const half = Math.floor(text.length / 2);
    yield text.slice(0, half);
    yield text.slice(half);
  }
}
