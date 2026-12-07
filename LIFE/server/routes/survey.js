/**
 * L.I.F.E. Evaluation survey (ISO/IEC 25010 questionnaire in the app)
 *   GET  /api/survey             questions + this account's answers (every role)
 *   PUT  /api/survey             save or update this account's answers (every role)
 *   GET  /api/survey/results     summary per item / characteristic / group (admin)
 *   GET  /api/survey/export      CSV in the likert-responses template format (admin)
 *
 * Statements (trainer or admin):
 *   GET    /api/survey/items                every statement, removed ones too
 *   POST   /api/survey/items                { section: 'FS'|'PE'|'US'|'RE'|'SE'|'PO', text } -> new statement
 *   PUT    /api/survey/items/:code          { text }
 *   DELETE /api/survey/items/:code          remove (hidden and left out of the results; can be restored)
 *   POST   /api/survey/items/:code/restore
 *   POST   /api/survey/items/:code/move     { direction: 'up' | 'down' } within its characteristic
 *   POST   /api/survey/items/reset          restore the 24 default statements (added ones are kept)
 */

import express from 'express';
import { prepare } from '../db.js';
import { authenticate } from '../middleware/auth.js';
import { adminOnly, practiceAccess, trainerOrAdmin } from '../middleware/roles.js';
import { fail, handle, optionalString } from '../lib/validate.js';
import { SURVEY_SCALE, surveyCsvRows, surveySummary } from '../lib/survey.js';
import {
    SURVEY_SECTION_TITLES, activeSurveyCodes, activeSurveySections, allSurveyCodes, createSurveyItem, moveSurveyItem,
    setSurveyItemActive, surveyBank, surveyItem, updateSurveyItem, validateSurveyText,
} from '../lib/questionBank.js';
import { seedQuestionBanks } from '../db.js';
import { sendCsv } from './export.js';
import { audit } from '../lib/audit.js';

const router = express.Router();
router.use(authenticate);

const safeJson = text => { try { return JSON.parse(text || '{}'); } catch { return {}; } };
const groupFor = role => (role === 'trainee' ? 'Trainee' : 'Trainer');
const allResponses = () => prepare('SELECT respondent_group, answers, comment, created_at, updated_at FROM survey_responses ORDER BY response_id').all()
    .map(row => ({ ...row, answers: safeJson(row.answers) }));

router.get('/', practiceAccess, (req, res) => {
    const mine = prepare('SELECT answers, comment, created_at, updated_at FROM survey_responses WHERE user_id = ?').get(req.user.userId);
    res.json({
        sections: activeSurveySections(),
        scale: SURVEY_SCALE,
        group: groupFor(req.user.role),
        response: mine ? { answers: safeJson(mine.answers), comment: mine.comment || '', created_at: mine.created_at, updated_at: mine.updated_at } : null,
    });
});

router.put('/', practiceAccess, (req, res) => {
    const answers = req.body?.answers;
    if (!answers || typeof answers !== 'object' || Array.isArray(answers)) fail('answers must be an object');
    const active = activeSurveyCodes();
    const known = new Set(allSurveyCodes());
    const unknown = Object.keys(answers).find(code => !known.has(code));
    if (unknown) fail(`Unknown item ${unknown}`);
    // Answers to statements removed since are kept as they were; every current statement must be answered.
    const previous = safeJson(prepare('SELECT answers FROM survey_responses WHERE user_id = ?').get(req.user.userId)?.answers);
    const clean = Object.fromEntries(Object.entries(previous).filter(([code]) => known.has(code) && !active.includes(code)));
    for (const code of active) {
        const score = answers[code];
        if (!Number.isInteger(score) || score < 1 || score > 5) fail(`Please answer every statement (${code} is missing)`);
        clean[code] = score;
    }
    const comment = optionalString(req.body?.comment, 'Comment', { maxLength: 2000 }) || null;
    const existed = Boolean(prepare('SELECT 1 FROM survey_responses WHERE user_id = ?').get(req.user.userId));
    prepare(`
        INSERT INTO survey_responses (user_id, respondent_group, answers, comment)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET answers = excluded.answers, comment = excluded.comment,
            respondent_group = excluded.respondent_group, updated_at = datetime('now')
    `).run(req.user.userId, groupFor(req.user.role), JSON.stringify(clean), comment);
    audit(req.user, existed ? 'survey.updated' : 'survey.submitted', 'Evaluation survey');
    res.json({ message: existed ? 'Your answers were updated' : 'Thank you! Your answers were saved' });
});

router.get('/results', adminOnly, (req, res) => {
    const responses = allResponses();
    res.json({
        summary: surveySummary(responses, activeSurveyCodes()),
        by_group: { Trainee: responses.filter(r => r.respondent_group === 'Trainee').length, Trainer: responses.filter(r => r.respondent_group === 'Trainer').length },
        comments: responses.filter(r => r.comment).map(r => ({ group: r.respondent_group, comment: r.comment, date: r.updated_at })),
        sections: activeSurveySections(),
    });
});

router.get('/export', adminOnly, (req, res) => {
    const codes = activeSurveyCodes();
    const columns = { respondent: 'respondent', group: 'group', ...Object.fromEntries(codes.map(code => [code, code])) };
    audit(req.user, 'survey.exported', 'Evaluation survey responses (CSV)');
    sendCsv(res, `life_survey_responses_${new Date().toISOString().slice(0, 10)}.csv`, columns, surveyCsvRows(allResponses(), codes));
});

// ---------------------------------------------------------------- statements (staff)

const itemLabel = item => `Survey statement ${item.code} (${item.section_title})`;
const existing = code => {
    const item = surveyItem(code);
    if (!item) { const err = new Error('Statement not found'); err.status = 404; throw err; }
    return item;
};

router.get('/items', trainerOrAdmin, (req, res) => {
    const answered = {};
    for (const row of allResponses()) for (const code of Object.keys(row.answers)) answered[code] = (answered[code] ?? 0) + 1;
    res.json({
        sections: Object.entries(SURVEY_SECTION_TITLES).map(([code, title]) => ({ code, title })),
        items: surveyBank({ includeRemoved: true }).map(item => ({ ...item, times_answered: answered[item.code] ?? 0 })),
    });
});

router.post('/items', trainerOrAdmin, handle(async (req, res) => {
    const item = createSurveyItem(String(req.body?.section ?? ''), validateSurveyText(req.body), req.user.username);
    audit(req.user, 'survey.item_created', itemLabel(item), item.text.slice(0, 120));
    res.status(201).json({ item });
}));

router.put('/items/:code', trainerOrAdmin, handle(async (req, res) => {
    const item = updateSurveyItem(existing(req.params.code).code, validateSurveyText(req.body), req.user.username);
    audit(req.user, 'survey.item_updated', itemLabel(item), item.text.slice(0, 120));
    res.json({ item });
}));

router.delete('/items/:code', trainerOrAdmin, handle(async (req, res) => {
    const item = setSurveyItemActive(existing(req.params.code).code, false, req.user.username);
    audit(req.user, 'survey.item_removed', itemLabel(item));
    res.json({ item, message: 'Statement removed. Its answers are kept; you can restore it.' });
}));

router.post('/items/:code/restore', trainerOrAdmin, handle(async (req, res) => {
    const item = setSurveyItemActive(existing(req.params.code).code, true, req.user.username);
    audit(req.user, 'survey.item_restored', itemLabel(item));
    res.json({ item });
}));

router.post('/items/:code/move', trainerOrAdmin, handle(async (req, res) => {
    moveSurveyItem(existing(req.params.code).code, req.body?.direction === 'up' ? 'up' : 'down');
    res.json({ moved: true });
}));

router.post('/items/reset', trainerOrAdmin, (req, res) => {
    seedQuestionBanks({ surveyOnly: true, overwrite: true }, req.user.username);
    audit(req.user, 'survey.items_reset', 'Evaluation survey', 'Default statements restored');
    res.json({ message: 'The 24 default statements were restored. Statements you added are kept.' });
});

export default router;
