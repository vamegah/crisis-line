import { describe, expect, it } from 'vitest';
import { ConversationMemory } from '../../src/memory/conversation.js';
import { classifyUtterance } from '../../src/simulation/utterance.js';

describe('utterance classification (P3.7, AC5.10)', () => {
  it.each([
    ['', 'unintelligible'],
    ['...', 'unintelligible'],
    ['123', 'unintelligible'],
    ['Can you repeat that?', 'repeat_request'],
    ['Sorry, what did you say?', 'repeat_request'],
    ['Please slow down', 'slow_down_request'],
    ['What did you say about the data you copied from the servers?', 'dialogue'],
    ['How do I know you have our files?', 'dialogue'],
  ])('"%s" is %s', (text, kind) => {
    expect(classifyUtterance(text)).toBe(kind);
  });
});

describe('conversation memory (P3.6)', () => {
  it('is bounded, scoped per session and clearable', () => {
    const m = new ConversationMemory(3);
    for (let i = 0; i < 5; i++) m.append('a', { speaker: 'trainee', text: String(i) });
    m.append('b', { speaker: 'npc', text: 'other' });
    expect(m.history('a').map((t) => t.text)).toEqual(['2', '3', '4']);
    expect(m.history('b')).toHaveLength(1);
    m.clear('a');
    expect(m.history('a')).toEqual([]);
    expect(m.size()).toBe(1);
  });

  it('truncates the last NPC line to what was heard', () => {
    const m = new ConversationMemory();
    m.append('a', { speaker: 'npc', text: 'One two three four.' });
    m.append('a', { speaker: 'trainee', text: 'wait' });
    m.truncateLastNpcLine('a', 'One two');
    expect(m.lastNpcLine('a')).toBe('One two...');
  });
});
