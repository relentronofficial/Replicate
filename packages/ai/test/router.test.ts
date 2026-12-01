import { describe, expect, it } from 'vitest';
import { ModelRouter } from '../src/index.js';
import { FakeClock, routes } from './helpers.js';

describe('ModelRouter circuit breaker', () => {
  it('orders models by priority per role', () => {
    expect(new ModelRouter(routes).candidates('fast')).toEqual(['fast/one', 'fast/two']);
    expect(new ModelRouter(routes).candidates('judge')).toEqual([]);
  });

  it('removes a model for 10 minutes after 5 failures in 2 minutes', () => {
    const clock = new FakeClock();
    const router = new ModelRouter(routes, { clock });
    for (let i = 0; i < 4; i++) {
      router.recordFailure('fast/one');
      clock.advance(20_000);
    }
    expect(router.candidates('fast')).toEqual(['fast/one', 'fast/two']); // 4 failures: still in
    router.recordFailure('fast/one'); // 5th within 2 min
    expect(router.candidates('fast')).toEqual(['fast/two']);
    clock.advance(10 * 60_000 - 1);
    expect(router.candidates('fast')).toEqual(['fast/two']);
    clock.advance(1);
    expect(router.candidates('fast')).toEqual(['fast/one', 'fast/two']);
  });

  it('does not count failures older than the 2-minute window', () => {
    const clock = new FakeClock();
    const router = new ModelRouter(routes, { clock });
    for (let i = 0; i < 5; i++) {
      router.recordFailure('fast/one');
      clock.advance(40_000); // 5 failures over 160 s
    }
    expect(router.candidates('fast')).toContain('fast/one');
  });

  it('resets the failure count after a success', () => {
    const clock = new FakeClock();
    const router = new ModelRouter(routes, { clock });
    for (let i = 0; i < 4; i++) router.recordFailure('fast/one');
    router.recordSuccess('fast/one');
    router.recordFailure('fast/one');
    expect(router.candidates('fast')).toContain('fast/one');
  });
});
