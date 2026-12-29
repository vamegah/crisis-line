import type { Condition } from './schema.js';

/** Read-only view of what a condition may inspect. */
export interface ConditionContext {
  stage: string;
  variables: Readonly<Record<string, number>>;
  disclosedFacts: readonly string[];
  traineeTurns: number;
  /** Signals carried by the event being processed. Empty outside trainee turns. */
  signals: readonly string[];
}

/** Pure, deterministic condition evaluation. */
export function evaluate(c: Condition, ctx: ConditionContext): boolean {
  if ('always' in c) return true;
  if ('all' in c) return c.all.every((x) => evaluate(x, ctx));
  if ('any' in c) return c.any.some((x) => evaluate(x, ctx));
  if ('not' in c) return !evaluate(c.not, ctx);
  if ('signal' in c) return ctx.signals.includes(c.signal);
  if ('var' in c) {
    const v = ctx.variables[c.var];
    if (v === undefined) return false;
    if (c.gte !== undefined && v < c.gte) return false;
    if (c.lte !== undefined && v > c.lte) return false;
    return true;
  }
  if ('stage' in c) return c.stage.includes(ctx.stage);
  if ('factDisclosed' in c) return ctx.disclosedFacts.includes(c.factDisclosed);
  return ctx.traineeTurns >= c.traineeTurnsAtLeast;
}
