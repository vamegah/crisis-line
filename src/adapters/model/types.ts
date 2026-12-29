import type { DialogueInput, DialogueModel } from '../../characters/dialogue-types.js';

/**
 * No real provider adapter exists yet (open question Q2). Tests use a scripted fake and the
 * server can run with the offline model.
 */

export class ModelTimeoutError extends Error {
  constructor(ms: number) {
    super(`model did not answer within ${String(ms)} ms`);
    this.name = 'ModelTimeoutError';
  }
}

/** Runs `generate` with a timeout. The model receives an aborted signal when time runs out. */
export async function generateWithTimeout(
  model: DialogueModel,
  input: DialogueInput,
  timeoutMs: number,
): Promise<string> {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new ModelTimeoutError(timeoutMs));
    }, timeoutMs);
  });
  try {
    return await Promise.race([model.generate(input, controller.signal), timeout]);
  } finally {
    clearTimeout(timer);
  }
}
