/**
 * Editable question banks: the CPR Quiz questions (quiz_questions) and the evaluation survey
 * statements (survey_items). Trainers and admins edit them in the app.
 *
 * Nothing is ever hard-deleted: a removed question or statement is hidden (is_active = 0) and can
 * be restored, and ids/codes are never reused, so earlier quiz attempts and survey answers keep
 * their meaning. Scores already given are stored with each attempt and do not change.
 */

import { prepare, transaction } from '../db.js';
import { fail, optionalString } from './validate.js';
import { SURVEY_SECTIONS } from './survey.js';

const safeJson = (text, fallback) => { try { return JSON.parse(text); } catch { return fallback; } };

export const SURVEY_SECTION_TITLES = Object.fromEntries(SURVEY_SECTIONS.map(section => [section.code, section.title]));
export const SURVEY_SECTION_CODES = SURVEY_SECTIONS.map(section => section.code);

// ------------------------------------------------------------------ quiz

const toQuestion = row => ({
    id: row.question_id,
    topic: row.topic,
    text: row.text,
    choices: safeJson(row.choices, []),
    answer: row.answer,
    explanation: row.explanation,
    position: row.position,
    active: Boolean(row.is_active),
    updated_by: row.updated_by,
    updated_at: row.updated_at,
});

/** Every question, in order (removed ones too when includeRemoved). */
export function quizBank({ includeRemoved = false } = {}) {
    return prepare(`SELECT * FROM quiz_questions ${includeRemoved ? '' : 'WHERE is_active = 1'} ORDER BY position, question_id`).all().map(toQuestion);
}

/** The questions a quiz attempt uses now. */
export const activeQuizQuestions = () => quizBank();

export function quizQuestion(id) {
    const row = prepare('SELECT * FROM quiz_questions WHERE question_id = ?').get(id);
    return row ? toQuestion(row) : null;
}

/** Validate a question from the editor: topic, text, 2-6 distinct choices, the correct one, explanation. */
export function validateQuizQuestion(body) {
    if (!body || typeof body !== 'object') fail('Question details are required');
    const topic = optionalString(body.topic, 'Topic', { maxLength: 60, required: true });
    const text = optionalString(body.text, 'Question', { maxLength: 500, required: true });
    if (!Array.isArray(body.choices)) fail('Choices must be a list');
    const choices = body.choices.map((choice, i) => optionalString(choice, `Choice ${i + 1}`, { maxLength: 300, required: true }));
    if (choices.length < 2 || choices.length > 6) fail('A question needs 2 to 6 choices');
    if (new Set(choices.map(choice => choice.toLowerCase())).size !== choices.length) fail('Two choices are the same');
    const answer = body.answer;
    if (!Number.isInteger(answer) || answer < 0 || answer >= choices.length) fail('Mark which choice is correct');
    const explanation = optionalString(body.explanation, 'Explanation', { maxLength: 1000 }) || '';
    return { topic, text, choices, answer, explanation };
}

function nextQuizId() {
    const numbers = prepare('SELECT question_id FROM quiz_questions').all()
        .map(row => Number(/^Q(\d+)$/.exec(row.question_id)?.[1] || 0));
    return `Q${Math.max(0, ...numbers) + 1}`;
}

const nextPosition = table => (prepare(`SELECT MAX(position) AS p FROM ${table}`).get()?.p ?? 0) + 10;

export function createQuizQuestion(input, username) {
    const id = nextQuizId();
    prepare(`
        INSERT INTO quiz_questions (question_id, topic, text, choices, answer, explanation, position, is_active, updated_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)
    `).run(id, input.topic, input.text, JSON.stringify(input.choices), input.answer, input.explanation, nextPosition('quiz_questions'), username);
    return quizQuestion(id);
}

export function updateQuizQuestion(id, input, username) {
    prepare(`
        UPDATE quiz_questions SET topic = ?, text = ?, choices = ?, answer = ?, explanation = ?, updated_by = ?, updated_at = datetime('now')
        WHERE question_id = ?
    `).run(input.topic, input.text, JSON.stringify(input.choices), input.answer, input.explanation, username, id);
    return quizQuestion(id);
}

export function setQuizQuestionActive(id, active, username) {
    if (!active && prepare('SELECT COUNT(*) AS n FROM quiz_questions WHERE is_active = 1').get().n <= 1) {
        fail('The quiz needs at least one question');
    }
    prepare("UPDATE quiz_questions SET is_active = ?, updated_by = ?, updated_at = datetime('now') WHERE question_id = ?").run(active ? 1 : 0, username, id);
    return quizQuestion(id);
}

/** Swap a row with its neighbour (by position) in the same list. */
function move(table, key, value, direction, scope = '', scopeParams = []) {
    const rows = prepare(`SELECT ${key} AS id, position FROM ${table} ${scope ? `WHERE ${scope}` : ''} ORDER BY position, ${key}`).all(...scopeParams);
    const index = rows.findIndex(row => row.id === value);
    const other = rows[index + (direction === 'up' ? -1 : 1)];
    if (index < 0 || !other) return false;
    transaction(() => {
        // Renumber first so equal positions can always be swapped.
        rows.forEach((row, i) => prepare(`UPDATE ${table} SET position = ? WHERE ${key} = ?`).run((i + 1) * 10, row.id));
        prepare(`UPDATE ${table} SET position = ? WHERE ${key} = ?`).run((rows.indexOf(other) + 1) * 10, value);
        prepare(`UPDATE ${table} SET position = ? WHERE ${key} = ?`).run((index + 1) * 10, other.id);
    });
    return true;
}

export const moveQuizQuestion = (id, direction) => move('quiz_questions', 'question_id', id, direction);

/** How many saved attempts answered each question (to warn before editing a question already used). */
export function quizAnswerCounts() {
    const counts = {};
    for (const row of prepare('SELECT answers FROM quiz_attempts').all()) {
        for (const id of Object.keys(safeJson(row.answers, {}))) counts[id] = (counts[id] ?? 0) + 1;
    }
    return counts;
}

// ------------------------------------------------------------------ survey

const toItem = row => ({
    code: row.code,
    section: row.section,
    section_title: SURVEY_SECTION_TITLES[row.section],
    text: row.text,
    position: row.position,
    active: Boolean(row.is_active),
    updated_by: row.updated_by,
    updated_at: row.updated_at,
});

export function surveyBank({ includeRemoved = false } = {}) {
    const items = prepare(`SELECT * FROM survey_items ${includeRemoved ? '' : 'WHERE is_active = 1'} ORDER BY position, code`).all().map(toItem);
    const order = code => SURVEY_SECTION_CODES.indexOf(code);
    return items.sort((a, b) => order(a.section) - order(b.section) || a.position - b.position);
}

/** The questionnaire as shown to respondents: the six characteristics with their active statements. */
export function activeSurveySections() {
    const items = surveyBank();
    return SURVEY_SECTIONS.map(section => ({
        code: section.code,
        title: section.title,
        items: items.filter(item => item.section === section.code).map(item => ({ code: item.code, text: item.text })),
    })).filter(section => section.items.length);
}

export const activeSurveyCodes = () => surveyBank().map(item => item.code);
export const allSurveyCodes = () => surveyBank({ includeRemoved: true }).map(item => item.code);

export function surveyItem(code) {
    const row = prepare('SELECT * FROM survey_items WHERE code = ?').get(code);
    return row ? toItem(row) : null;
}

export function validateSurveyText(body) {
    return optionalString(body?.text, 'Statement', { maxLength: 400, required: true });
}

export function createSurveyItem(section, text, username) {
    if (!SURVEY_SECTION_CODES.includes(section)) fail('Choose one of the six quality characteristics');
    const numbers = prepare('SELECT code FROM survey_items WHERE section = ?').all(section)
        .map(row => Number(new RegExp(`^${section}(\\d+)$`).exec(row.code)?.[1] || 0));
    const code = `${section}${Math.max(0, ...numbers) + 1}`;
    prepare('INSERT INTO survey_items (code, section, text, position, is_active, updated_by) VALUES (?, ?, ?, ?, 1, ?)')
        .run(code, section, text, nextPosition('survey_items'), username);
    return surveyItem(code);
}

export function updateSurveyItem(code, text, username) {
    prepare("UPDATE survey_items SET text = ?, updated_by = ?, updated_at = datetime('now') WHERE code = ?").run(text, username, code);
    return surveyItem(code);
}

export function setSurveyItemActive(code, active, username) {
    const item = surveyItem(code);
    if (!active && prepare('SELECT COUNT(*) AS n FROM survey_items WHERE is_active = 1 AND section = ?').get(item.section).n <= 1) {
        fail(`${item.section_title} needs at least one statement`);
    }
    prepare("UPDATE survey_items SET is_active = ?, updated_by = ?, updated_at = datetime('now') WHERE code = ?").run(active ? 1 : 0, username, code);
    return surveyItem(code);
}

export function moveSurveyItem(code, direction) {
    const item = surveyItem(code);
    return move('survey_items', 'code', code, direction, 'section = ?', [item.section]);
}
