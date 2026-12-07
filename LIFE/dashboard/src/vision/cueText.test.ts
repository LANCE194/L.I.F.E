/**
 * Cue wording in English and Filipino, and the compression fraction (CCF) shared with the server.
 */
import { describe, expect, it } from 'vitest';
import { AED_STEPS } from '../cpr/flow';
import { aedStepText, CUE_LANGUAGES, cueText, promptText, speechLanguage } from './cueText';
import type { CueKind } from './coach';
import { compressionFraction } from '../../../server/lib/ccf.js';

const KINDS: CueKind[] = ['position', 'arm', 'begin', 'resume', 'elbows', 'faster', 'slower', 'good'];

describe('cue text', () => {
  it('words every cue in every language, differently from English', () => {
    for (const language of CUE_LANGUAGES) {
      for (const kind of KINDS) expect(cueText(kind, language).length).toBeGreaterThan(3);
    }
    for (const kind of KINDS) expect(cueText(kind, 'fil')).not.toBe(cueText(kind, 'en'));
  });

  it('fills counts into prompts and translates every AED step', () => {
    expect(promptText('breathsDue', 'en', 30)).toBe('30 done: give 2 breaths');
    expect(promptText('breathsDue', 'fil', 30)).toContain('30');
    AED_STEPS.forEach((step, index) => {
      expect(aedStepText(index, step, 'en')).toBe(step);
      expect(aedStepText(index, step, 'fil')).not.toBe(step);
    });
    expect(speechLanguage('fil')).toBe('fil-PH');
    expect(speechLanguage('en')).toMatch(/^en/);
  });
});

describe('compressionFraction', () => {
  const steady = (count: number, gapMs: number, startMs = 0) => Array.from({ length: count }, (_, i) => startMs + i * gapMs);

  it('is about 100% for unbroken compressions over the whole session', () => {
    // 110/min for 60 s
    expect(compressionFraction(steady(110, 545), 60)).toBeGreaterThan(98);
  });

  it('leaves out pauses longer than 2 s (breaths, hesitation)', () => {
    // 30 s compressing, a 10 s pause, then 20 s compressing = 50/60 s hands-on
    const first = steady(55, 545);
    const second = steady(37, 545, first[first.length - 1] + 10_000);
    const ccf = compressionFraction([...first, ...second], 60);
    expect(ccf).toBeGreaterThan(78);
    expect(ccf).toBeLessThan(88);
  });

  it('handles empty or very short sessions', () => {
    expect(compressionFraction([], 60)).toBeNull();
    expect(compressionFraction([0], 0)).toBeNull();
    expect(compressionFraction([0], 60)).toBe(0);
    expect(compressionFraction(steady(200, 500), 30)).toBeLessThanOrEqual(100);
  });
});
