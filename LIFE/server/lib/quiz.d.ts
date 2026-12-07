export const QUIZ_PASS_PCT: number;
export interface QuizQuestionDef { id: string; topic: string; text: string; choices: string[]; answer: number; explanation: string }
export const QUIZ_QUESTIONS: QuizQuestionDef[];
export function publicQuestions(): { id: string; topic: string; text: string; choices: string[] }[];
export function scoreQuiz(answers: Record<string, number>): {
  correct: number; total: number; score_pct: number; passed: boolean;
  review: (QuizQuestionDef & { chosen: number; correct: boolean })[];
  topics: { topic: string; correct: number; total: number }[];
};
export function validateAnswers(body: unknown): { answers?: Record<string, number>; error?: string };
export function itemAnalysis(attempts: { answers: Record<string, number> }[]): unknown[];
