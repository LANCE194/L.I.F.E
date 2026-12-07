/**
 * Shared medical-training logic used by both the server and the app: rescuer fatigue and the
 * CPR knowledge quiz bank.
 */
import { describe, expect, it } from 'vitest';
import { fatigueAnalysis, fatigueCounts } from '../../../server/lib/fatigue.js';
import { QUIZ_QUESTIONS, scoreQuiz, validateAnswers } from '../../../server/lib/quiz.js';

const rows = (count: number, at: (i: number) => { bpm: number; locked: boolean }) =>
  Array.from({ length: count }, (_, i) => ({ ts: i * 545, bpm: at(i).bpm, elbow_angle: at(i).locked ? 172 : 140, elbow_locked: at(i).locked }));

describe('fatigueAnalysis', () => {
  it('reports steady quality as no fatigue', () => {
    const result = fatigueAnalysis(rows(200, () => ({ bpm: 110, locked: true })))!;
    expect(result.fatigued).toBe(false);
    expect(result.quality_drop).toBe(0);
    expect(fatigueCounts(result)).toMatchObject({ fatigued: 0, fatigue_drop_pts: 0 });
  });

  it('flags falling quality, bent elbows and a slowing rate at the end', () => {
    const result = fatigueAnalysis(rows(200, i => (i > 125 ? { bpm: 92, locked: i % 3 !== 0 } : { bpm: 112, locked: true })))!;
    expect(result.fatigued).toBe(true);
    expect(result.first.quality).toBe(100);
    expect(result.last.quality).toBe(0);
    expect(result.rate_drift).toBeLessThanOrEqual(-10);
    expect(result.reasons.length).toBeGreaterThanOrEqual(2);
  });

  it('uses the configured target rate', () => {
    const fast = rows(200, () => ({ bpm: 125, locked: true }));
    expect(fatigueAnalysis(fast, { bpmMin: 100, bpmMax: 120 })!.first.quality).toBe(0);
    expect(fatigueAnalysis(fast, { bpmMin: 100, bpmMax: 130 })!.first.quality).toBe(100);
  });

  it('needs enough compressions and time', () => {
    expect(fatigueAnalysis(rows(20, () => ({ bpm: 110, locked: true })))).toBeNull();
    expect(fatigueAnalysis(Array.from({ length: 100 }, (_, i) => ({ ts: i * 100, bpm: 110, elbow_angle: 170, elbow_locked: true })))).toBeNull();
    expect(fatigueCounts(null)).toEqual({});
  });
});

describe('CPR knowledge quiz bank', () => {
  it('has unique ids, four choices and a valid answer per question', () => {
    expect(new Set(QUIZ_QUESTIONS.map(q => q.id)).size).toBe(QUIZ_QUESTIONS.length);
    for (const q of QUIZ_QUESTIONS) {
      expect(q.choices).toHaveLength(4);
      expect(new Set(q.choices).size).toBe(4);
      expect(q.answer).toBeGreaterThanOrEqual(0);
      expect(q.answer).toBeLessThan(4);
      expect(q.explanation.length).toBeGreaterThan(20);
    }
  });

  it('matches the guideline values the rest of the app uses', () => {
    const answerOf = (id: string) => { const q = QUIZ_QUESTIONS.find(item => item.id === id)!; return q.choices[q.answer]; };
    expect(answerOf('Q6')).toContain('100 to 120');
    expect(answerOf('Q7')).toContain('5 cm');
    expect(answerOf('Q10')).toContain('30 compressions to 2 breaths');
    expect(answerOf('Q17')).toBe('15:2');
    expect(answerOf('Q4')).toBe('911');
  });

  it('scores answers and rejects incomplete ones', () => {
    const all = Object.fromEntries(QUIZ_QUESTIONS.map(q => [q.id, q.answer]));
    expect(scoreQuiz(all)).toMatchObject({ correct: QUIZ_QUESTIONS.length, score_pct: 100, passed: true });
    expect(validateAnswers({ Q1: 0 }).error).toMatch(/Answer every question/);
    expect(validateAnswers({ ...all, Q3: 9 }).error).toMatch(/Q3/);
    expect(validateAnswers(all).answers).toEqual(all);
  });
});
