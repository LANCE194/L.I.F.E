export const QUIZ_PASS_PCT: number;
export interface QuizQuestionDef { id: string; topic: string; text: string; choices: string[]; answer: number; explanation: string }
export const QUIZ_QUESTIONS: QuizQuestionDef[];
export function publicQuestions(questions?: QuizQuestionDef[]): { id: string; topic: string; text: string; choices: string[] }[];
export function scoreQuiz(answers: Record<string, number>, questions?: QuizQuestionDef[]): {
  correct: number; total: number; score_pct: number; passed: boolean;
  review: (QuizQuestionDef & { chosen: number; correct: boolean })[];
  topics: { topic: string; correct: number; total: number }[];
};
export function validateAnswers(body: unknown, questions?: QuizQuestionDef[]): { answers?: Record<string, number>; error?: string };
export function itemAnalysis(attempts: { answers: Record<string, number> }[], questions?: QuizQuestionDef[]): unknown[];
