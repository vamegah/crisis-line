/**
 * Dialogue model contract, owned by the domain. Provider adapters in src/adapters/model/
 * implement it. The model returns raw text, which is untrusted and validated before use.
 */
export interface DialogueMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface DialogueInput {
  system: string;
  messages: DialogueMessage[];
}

export interface DialogueModel {
  /** Stable name for logs and reports, for example "offline" or "fake". */
  readonly name: string;
  generate(input: DialogueInput, signal: AbortSignal): Promise<string>;
}
