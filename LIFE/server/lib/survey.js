/**
 * ISO/IEC 25010 evaluation questionnaire (paper section 3.10), answered in the app.
 * Items match docs/evaluation/questionnaire.html; results use the same scoring as
 * "node scripts/evaluate.mjs --likert" (weighted mean, SD, paper Table 5 interpretation), and the
 * CSV export has the columns of docs/evaluation/likert-responses-template.csv.
 *
 * SURVEY_SECTIONS holds the default statements. Trainers and admins can edit them in the app
 * (survey_items table, seeded with these); the six ISO/IEC 25010 characteristics stay fixed because
 * the results are scored by characteristic. The functions below take the item codes to use.
 */

import { likertSummary } from '../../scripts/evaluate.mjs';

export const SURVEY_SECTIONS = [
    { code: 'FS', title: 'Functional suitability', items: [
        'The system correctly shows whether my elbows are locked (arms straight) during compressions.',
        'The system correctly shows my compression rate and tells me when to push faster or slow down.',
        'The step-by-step guide follows the correct adult CPR sequence (scene, response, breathing, call 911, compressions, breaths, AED).',
        'The session results, reports and certificate contain the information I need.',
    ] },
    { code: 'PE', title: 'Performance efficiency', items: [
        'The feedback on the screen appears without noticeable delay.',
        'The camera view and body tracking run smoothly on the computer used.',
        'The system starts and is ready to use within an acceptable time.',
        'Saving a session and opening results and reports is fast.',
    ] },
    { code: 'US', title: 'Usability', items: [
        'The system is easy to learn to use.',
        'The on-screen messages and colors are easy to understand while doing compressions.',
        'The buttons, menus and pages are clearly labeled and easy to find.',
        'The feedback helped me improve my CPR technique.',
    ] },
    { code: 'RE', title: 'Reliability', items: [
        'The system worked without crashing or freezing during my sessions.',
        'My session results were saved correctly.',
        'The system kept working when the trainee briefly moved out of the camera view.',
        'The system gives consistent results when the same technique is repeated.',
    ] },
    { code: 'SE', title: 'Security', items: [
        'Only people with an account can sign in to the system.',
        'Trainees can see only their own results.',
        'I am confident that the camera video is not recorded or stored.',
        'Trainee information is kept private and protected by passwords.',
    ] },
    { code: 'PO', title: 'Portability', items: [
        'The system can be set up easily on another computer.',
        'The system works in common web browsers (Chrome or Edge).',
        'The system works without an internet connection once installed on the laptop.',
        'The system works with an ordinary built-in or USB webcam.',
    ] },
];

export const SURVEY_ITEM_CODES = SURVEY_SECTIONS.flatMap(section => section.items.map((_, i) => `${section.code}${i + 1}`));

export const SURVEY_SCALE = [
    { score: 5, label: 'Strongly agree' },
    { score: 4, label: 'Agree' },
    { score: 3, label: 'Neutral' },
    { score: 2, label: 'Disagree' },
    { score: 1, label: 'Strongly disagree' },
];

/** Rows for the CSV export (respondent, group, FS1..PO4), anonymous: respondent is a number. */
export function surveyCsvRows(responses, codes = SURVEY_ITEM_CODES) {
    return responses.map((response, index) => ({
        respondent: index + 1,
        group: response.respondent_group,
        ...Object.fromEntries(codes.map(code => [code, response.answers[code] ?? ''])),
    }));
}

const csvLine = values => values.map(value => String(value)).join(',');

/** Same summary as the evaluation script, from stored responses. */
export function surveySummary(responses, codes = SURVEY_ITEM_CODES) {
    const header = ['respondent', 'group', ...codes];
    const lines = [csvLine(header), ...surveyCsvRows(responses, codes).map(row => csvLine(header.map(key => row[key])))];
    return likertSummary(lines.join('\n'));
}
