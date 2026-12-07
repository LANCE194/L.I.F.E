/**
 * L.I.F.E. CPR knowledge quiz.
 *   GET  /api/quiz            questions (no answers) and the caller's own attempts
 *   POST /api/quiz/attempts   { answers: { Q1: 0-3, ... } } -> score with correct answers and explanations
 *   GET  /api/quiz/results    (staff) every trainee's first, latest and best score, and how often each question was answered correctly
 *   GET  /api/quiz/results/export  (staff) CSV, one row per attempt with a 1/0 column per question
 *                             (pre-test = attempt 1, post-test = latest; for the paired t-test and item difficulty)
 *
 * Question bank (trainer or admin):
 *   GET    /api/quiz/questions                 every question with its answer, explanation and use count
 *   POST   /api/quiz/questions                 { topic, text, choices[], answer, explanation } -> new question
 *   PUT    /api/quiz/questions/:id             edit a question
 *   DELETE /api/quiz/questions/:id             remove (hidden, kept for earlier attempts; can be restored)
 *   POST   /api/quiz/questions/:id/restore     put a removed question back
 *   POST   /api/quiz/questions/:id/move        { direction: 'up' | 'down' }
 *   POST   /api/quiz/questions/reset           restore the default questions (custom questions are kept)
 */

import express from 'express';
import { prepare } from '../db.js';
import { authenticate } from '../middleware/auth.js';
import { practiceAccess, trainerOrAdmin } from '../middleware/roles.js';
import { handle } from '../lib/validate.js';
import { audit } from '../lib/audit.js';
import { QUIZ_PASS_PCT, itemAnalysis, publicQuestions, scoreQuiz, validateAnswers } from '../lib/quiz.js';
import {
    activeQuizQuestions, createQuizQuestion, moveQuizQuestion, quizAnswerCounts, quizBank, quizQuestion,
    setQuizQuestionActive, updateQuizQuestion, validateQuizQuestion,
} from '../lib/questionBank.js';
import { seedQuestionBanks } from '../db.js';
import { viewScope } from '../lib/sections.js';
import { sendCsv } from './export.js';

const router = express.Router();
router.use(authenticate);

const parseAttempt = row => ({ ...row, answers: (() => { try { return JSON.parse(row.answers || '{}'); } catch { return {}; } })() });

function ownAttempts(userId) {
    return prepare('SELECT attempt_id, score_pct, correct, total, created_at FROM quiz_attempts WHERE user_id = ? ORDER BY created_at DESC, attempt_id DESC LIMIT 50').all(userId);
}

router.get('/', practiceAccess, (req, res) => {
    res.json({ questions: publicQuestions(activeQuizQuestions()), pass_pct: QUIZ_PASS_PCT, attempts: ownAttempts(req.user.userId) });
});

router.post('/attempts', practiceAccess, handle(async (req, res) => {
    const questions = activeQuizQuestions();
    const { answers, error } = validateAnswers(req.body?.answers, questions);
    if (error) return res.status(400).json({ error });
    const result = scoreQuiz(answers, questions);
    const traineeId = req.user.role === 'trainee' ? req.user.traineeId : null;
    const { lastInsertRowid } = prepare(`
        INSERT INTO quiz_attempts (user_id, trainee_id, score_pct, correct, total, answers) VALUES (?, ?, ?, ?, ?, ?)
    `).run(req.user.userId, traineeId, result.score_pct, result.correct, result.total, JSON.stringify(answers));
    audit(req.user, 'quiz.submitted', 'CPR knowledge quiz', `${result.score_pct}% (${result.correct}/${result.total})`);
    const attempt = prepare('SELECT attempt_id, score_pct, correct, total, created_at FROM quiz_attempts WHERE attempt_id = ?').get(lastInsertRowid);
    res.status(201).json({ attempt, ...result, pass_pct: QUIZ_PASS_PCT, attempts: ownAttempts(req.user.userId) });
}));

/** Trainee attempts the user may see (a trainer: his sections), optionally one organization/section. */
function traineeAttempts(organization, req) {
    const visible = viewScope(req.user, 'q.trainee_id', req.query.section);
    return prepare(`
        SELECT q.*, t.full_name, t.organization FROM quiz_attempts q
        JOIN trainees t ON t.trainee_id = q.trainee_id
        WHERE q.trainee_id IS NOT NULL ${organization ? 'AND t.organization = ?' : ''}${visible.sql}
        ORDER BY q.created_at, q.attempt_id
    `).all(...(organization ? [organization] : []), ...visible.params).map(parseAttempt);
}

const organizationParam = req => (typeof req.query.organization === 'string' ? req.query.organization.trim() : '');

router.get('/results/export', trainerOrAdmin, (req, res) => {
    const organization = organizationParam(req);
    const rows = traineeAttempts(organization, req);
    // Every question ever used, so earlier attempts keep their columns (removed ones are marked).
    const bank = quizBank({ includeRemoved: true });
    const total = new Map();
    for (const row of rows) total.set(row.trainee_id, (total.get(row.trainee_id) ?? 0) + 1);
    const seen = new Map();
    const columns = {
        trainee_id: 'Trainee ID', full_name: 'Trainee', organization: 'Organization', attempt: 'Attempt', attempts: 'Attempts',
        role: 'Pre/Post', date_time: 'Date/Time (UTC)', score_pct: 'Score %', correct: 'Correct', total: 'Questions', passed: 'Passed',
        ...Object.fromEntries(bank.map(q => [q.id, `${q.id} ${q.topic}${q.active ? '' : ' (removed)'}`])),
    };
    audit(req.user, 'quiz.exported', organization ? `Quiz results: ${organization}` : 'Quiz results: all organizations');
    sendCsv(res, `life_quiz_results_${new Date().toISOString().slice(0, 10)}.csv`, columns, rows.map(row => {
        const attempt = (seen.get(row.trainee_id) ?? 0) + 1;
        seen.set(row.trainee_id, attempt);
        const attempts = total.get(row.trainee_id);
        return {
            trainee_id: row.trainee_id,
            full_name: row.full_name,
            organization: row.organization ?? '',
            attempt,
            attempts,
            role: attempts === 1 ? 'Only' : attempt === 1 ? 'Pre' : attempt === attempts ? 'Post' : '',
            date_time: row.created_at,
            score_pct: row.score_pct,
            correct: row.correct,
            total: row.total,
            passed: row.score_pct >= QUIZ_PASS_PCT ? 'Yes' : 'No',
            ...Object.fromEntries(bank.map(q => [q.id, row.answers[q.id] === undefined ? '' : row.answers[q.id] === q.answer ? 1 : 0])),
        };
    }));
});

router.get('/results', trainerOrAdmin, (req, res) => {
    const organization = organizationParam(req);
    const rows = traineeAttempts(organization, req);
    const byTrainee = new Map();
    for (const row of rows) {
        const entry = byTrainee.get(row.trainee_id) ?? { trainee_id: row.trainee_id, full_name: row.full_name, organization: row.organization, attempts: 0, first: null, latest: null, best: null };
        entry.attempts += 1;
        if (!entry.first) entry.first = { score_pct: row.score_pct, created_at: row.created_at };
        entry.latest = { score_pct: row.score_pct, created_at: row.created_at };
        if (!entry.best || row.score_pct > entry.best.score_pct) entry.best = { score_pct: row.score_pct, created_at: row.created_at };
        byTrainee.set(row.trainee_id, entry);
    }
    const trainees = [...byTrainee.values()]
        .map(entry => ({ ...entry, passed: entry.best.score_pct >= QUIZ_PASS_PCT, gain: entry.attempts > 1 ? Math.round((entry.latest.score_pct - entry.first.score_pct) * 10) / 10 : null }))
        .sort((a, b) => a.full_name.localeCompare(b.full_name));
    const mean = list => (list.length ? Math.round((list.reduce((sum, value) => sum + value, 0) / list.length) * 10) / 10 : null);
    const retaken = trainees.filter(entry => entry.attempts > 1);
    res.json({
        pass_pct: QUIZ_PASS_PCT,
        questions: activeQuizQuestions().length,
        summary: {
            trainees: trainees.length,
            attempts: rows.length,
            passed: trainees.filter(entry => entry.passed).length,
            avg_first: mean(trainees.map(entry => entry.first.score_pct)),
            avg_latest: mean(trainees.map(entry => entry.latest.score_pct)),
            avg_gain: mean(retaken.map(entry => entry.gain)),
            retaken: retaken.length,
        },
        trainees,
        items: itemAnalysis(rows, activeQuizQuestions()),
        organizations: (() => {
            const visible = viewScope(req.user, 'trainee_id');
            return prepare(`SELECT DISTINCT organization FROM trainees WHERE organization IS NOT NULL AND organization <> ''${visible.sql} ORDER BY organization`)
                .all(...visible.params).map(row => row.organization);
        })(),
    });
});

// ---------------------------------------------------------------- question bank (staff)

const questionLabel = q => `Quiz question ${q.id} (${q.topic})`;
const existing = id => {
    const question = quizQuestion(id);
    if (!question) { const err = new Error('Question not found'); err.status = 404; throw err; }
    return question;
};

router.get('/questions', trainerOrAdmin, (req, res) => {
    const used = quizAnswerCounts();
    res.json({
        pass_pct: QUIZ_PASS_PCT,
        questions: quizBank({ includeRemoved: true }).map(q => ({ ...q, times_answered: used[q.id] ?? 0 })),
    });
});

router.post('/questions', trainerOrAdmin, handle(async (req, res) => {
    const question = createQuizQuestion(validateQuizQuestion(req.body), req.user.username);
    audit(req.user, 'quiz.question_created', questionLabel(question), question.text.slice(0, 120));
    res.status(201).json({ question });
}));

router.put('/questions/:id', trainerOrAdmin, handle(async (req, res) => {
    const before = existing(req.params.id);
    const input = validateQuizQuestion(req.body);
    const question = updateQuizQuestion(before.id, input, req.user.username);
    const answerChanged = before.choices[before.answer] !== question.choices[question.answer];
    audit(req.user, 'quiz.question_updated', questionLabel(question), answerChanged ? 'Correct answer changed' : 'Text edited');
    res.json({ question });
}));

router.delete('/questions/:id', trainerOrAdmin, handle(async (req, res) => {
    const question = setQuizQuestionActive(existing(req.params.id).id, false, req.user.username);
    audit(req.user, 'quiz.question_removed', questionLabel(question));
    res.json({ question, message: 'Question removed. Earlier attempts are kept; you can restore it.' });
}));

router.post('/questions/:id/restore', trainerOrAdmin, handle(async (req, res) => {
    const question = setQuizQuestionActive(existing(req.params.id).id, true, req.user.username);
    audit(req.user, 'quiz.question_restored', questionLabel(question));
    res.json({ question });
}));

router.post('/questions/:id/move', trainerOrAdmin, handle(async (req, res) => {
    const question = existing(req.params.id);
    const direction = req.body?.direction === 'up' ? 'up' : 'down';
    moveQuizQuestion(question.id, direction);
    res.json({ moved: true });
}));

router.post('/questions/reset', trainerOrAdmin, (req, res) => {
    seedQuestionBanks({ quizOnly: true, overwrite: true }, req.user.username);
    audit(req.user, 'quiz.questions_reset', 'CPR Quiz', 'Default questions restored');
    res.json({ message: 'The default questions were restored. Questions you added are kept.' });
});

export default router;
