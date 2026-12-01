import type { AiRole, ModelRoute } from '@replicut/schemas';
import { systemClock, type Clock } from './types.js';

export interface CircuitOptions {
  /** Failures that open the circuit (PRD 7.2: 5 failures in 2 min removes a model for 10 min). */
  threshold?: number;
  windowMs?: number;
  cooldownMs?: number;
  clock?: Clock;
}

/**
 * Role-based model router (PRD 7.2): roles map to an ordered model list from `ai_models`, and a
 * per-model circuit breaker takes failing models out for a while.
 */
export class ModelRouter {
  private readonly failures = new Map<string, number[]>();
  private readonly openUntil = new Map<string, number>();
  private readonly threshold: number;
  private readonly windowMs: number;
  private readonly cooldownMs: number;
  private readonly clock: Clock;

  constructor(
    private readonly routes: ModelRoute[],
    opts: CircuitOptions = {},
  ) {
    this.threshold = opts.threshold ?? 5;
    this.windowMs = opts.windowMs ?? 2 * 60_000;
    this.cooldownMs = opts.cooldownMs ?? 10 * 60_000;
    this.clock = opts.clock ?? systemClock;
  }

  /** Models for a role in priority order, skipping those with an open circuit. */
  candidates(role: AiRole): string[] {
    const now = this.clock.now();
    return this.routes
      .filter((r) => r.role === role)
      .sort((a, b) => a.priority - b.priority)
      .map((r) => r.modelId)
      .filter((model) => (this.openUntil.get(model) ?? 0) <= now);
  }

  recordFailure(model: string): void {
    const now = this.clock.now();
    const recent = (this.failures.get(model) ?? []).filter((t) => now - t < this.windowMs);
    recent.push(now);
    this.failures.set(model, recent);
    if (recent.length >= this.threshold) {
      this.openUntil.set(model, now + this.cooldownMs);
      this.failures.set(model, []);
    }
  }

  recordSuccess(model: string): void {
    this.failures.delete(model);
  }
}
