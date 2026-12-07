/**
 * L.I.F.E. Evaluation survey (ISO/IEC 25010 questionnaire in the app)
 *   GET  /api/survey             questions + this account's answers (every role)
 *   PUT  /api/survey             save or update this account's answers (every role)
 *   GET  /api/survey/results     summary per item / characteristic / group (admin)
 *   GET  /api/survey/export      CSV in the likert-responses template format (admin)
 */

import express from 'express';
import { prepare } from '../db.js';
import { authenticate } from '../middleware/auth.js';
import { adminOnly, practiceAccess } from '../middleware/roles.js';
import { fail, optionalString } from '../lib/validate.js';
import { SURVEY_ITEM_CODES, SURVEY_SCALE, SURVEY_SECTIONS, surveyCsvRows, surveySummary } from '../lib/survey.js';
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
        sections: SURVEY_SECTIONS.map(section => ({
            code: section.code,
            title: section.title,
            items: section.items.map((text, i) => ({ code: `${section.code}${i + 1}`, text })),
        })),
        scale: SURVEY_SCALE,
        group: groupFor(req.user.role),
        response: mine ? { answers: safeJson(mine.answers), comment: mine.comment || '', created_at: mine.created_at, updated_at: mine.updated_at } : null,
    });
});

router.put('/', practiceAccess, (req, res) => {
    const answers = req.body?.answers;
    if (!answers || typeof answers !== 'object' || Array.isArray(answers)) fail('answers must be an object');
    const clean = {};
    for (const code of SURVEY_ITEM_CODES) {
        const score = answers[code];
        if (!Number.isInteger(score) || score < 1 || score > 5) fail(`Please answer every statement (${code} is missing)`);
        clean[code] = score;
    }
    const unknown = Object.keys(answers).find(code => !SURVEY_ITEM_CODES.includes(code));
    if (unknown) fail(`Unknown item ${unknown}`);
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
        summary: surveySummary(responses),
        by_group: { Trainee: responses.filter(r => r.respondent_group === 'Trainee').length, Trainer: responses.filter(r => r.respondent_group === 'Trainer').length },
        comments: responses.filter(r => r.comment).map(r => ({ group: r.respondent_group, comment: r.comment, date: r.updated_at })),
        sections: SURVEY_SECTIONS.map(section => ({ code: section.code, title: section.title, items: section.items.map((text, i) => ({ code: `${section.code}${i + 1}`, text })) })),
    });
});

router.get('/export', adminOnly, (req, res) => {
    const columns = { respondent: 'respondent', group: 'group', ...Object.fromEntries(SURVEY_ITEM_CODES.map(code => [code, code])) };
    audit(req.user, 'survey.exported', 'Evaluation survey responses (CSV)');
    sendCsv(res, `life_survey_responses_${new Date().toISOString().slice(0, 10)}.csv`, columns, surveyCsvRows(allResponses()));
});

export default router;
