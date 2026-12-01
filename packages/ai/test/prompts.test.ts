import { describe, expect, it } from 'vitest';
import { PromptRegistry, parsePrompt, render } from '../src/index.js';

describe('prompt registry', () => {
  it('loads every prompt with an id@version ref and a role', () => {
    const registry = new PromptRegistry();
    expect(registry.get('style-judge')).toMatchObject({ ref: 'style-judge@1', role: 'vision' });
    expect(registry.get('content-beats')).toMatchObject({ ref: 'content-beats@1', role: 'fast' });
    expect(() => registry.get('nope')).toThrow();
  });

  it('rejects a prompt without a version or sections', () => {
    expect(() => parsePrompt('---\nid: x\nrole: fast\n---\n## System\na\n## User\nb')).toThrow();
    expect(() => parsePrompt('---\nid: x\nversion: 1\nrole: fast\n---\n## System\na')).toThrow();
  });

  it('fills placeholders and refuses missing ones', () => {
    expect(render('a {{x}} b', { x: '1' })).toBe('a 1 b');
    expect(() => render('{{y}}', {})).toThrow(/y missing/);
  });
});
