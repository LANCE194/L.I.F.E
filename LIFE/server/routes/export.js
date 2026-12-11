/**
 * L.I.F.E. Export Routes
 * CSV export functionality
 */

import express from 'express';
import { stringify } from 'csv-stringify';
import { prepare } from '../db.js';
import { authenticate } from '../middleware/auth.js';
import { trainerOrAdmin, adminOnly } from '../middleware/roles.js';
import { escapeHtml, csvSafeRow, attachmentHeader } from '../lib/escape.js';
import { applyDateRange, requiredId } from '../lib/validate.js';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import PDFDocumentCtor from 'pdfkit';
import {
    COLORS, startReport, summaryRow, table, heading, finishReport, logo, safeText, tzOffsetFrom,
    formatDate, formatDateTime, fixed1, duration, lineChart,
} from '../lib/pdfReport.js';
import { PROCEDURE_ITEMS, procedureItems, missedItems } from '../lib/procedure.js';
import { sessionTypeLabel } from '../lib/sessionFilters.js';
import { audit } from '../lib/audit.js';
import { OBSERVATION_ITEMS } from './sessions.js';
import { analyticsFor } from './stats.js';
import { competencyOverview, traineeSessions } from '../lib/records.js';
import { canSeeTrainee, viewScope } from '../lib/sections.js';

const wantsPdf = req => String(req.query.format || '').toLowerCase() === 'pdf';
const fileDate = () => new Date().toISOString().slice(0, 10);
const safeJson = text => { try { return JSON.parse(text || '{}'); } catch { return {}; } };
const resultColor = row => (row.result === 'Pass' ? COLORS.green : COLORS.crimson);

// Project emblem, embedded as a data URI so certificates work offline, in the sandboxed preview
// and as a standalone downloaded file (whose CSP only allows data: images).
const LOGO_FILE = fileURLToPath(new URL('../../dashboard/public/brand/logo-256.png', import.meta.url));
let logoDataUri;
function certificateLogo() {
    if (logoDataUri === undefined) {
        try {
            logoDataUri = `data:image/png;base64,${readFileSync(LOGO_FILE).toString('base64')}`;
        } catch {
            logoDataUri = null; // emblem missing: the certificate still renders without it
        }
    }
    return logoDataUri;
}

export function sendCsv(res, filename, columns, rows) {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', attachmentHeader(filename));
    // UTF-8 BOM so Excel shows accented names (e.g. ñ) correctly.
    res.write('﻿');
    const stringifier = stringify({ header: true, columns });
    stringifier.pipe(res);
    for (const row of rows) stringifier.write(csvSafeRow(row));
    stringifier.end();
}

const router = express.Router();

// All routes require authentication
router.use(authenticate);

/**
 * GET /api/export/sessions
 * Export sessions as CSV
 */
router.get('/sessions', trainerOrAdmin, (req, res) => {
    const { trainee_id, start_date, end_date } = req.query;

    let query = `
        SELECT
            s.session_id,
            s.date_time,
            s.trainee_id,
            t.full_name as trainee_name,
            t.organization,
            s.duration_sec,
            s.total_compressions,
            s.avg_bpm,
            s.elbow_lock_pct,
            s.accuracy_pct,
            s.result,
            s.counts,
            s.procedure_steps,
            s.observation
        FROM sessions s
        JOIN trainees t ON s.trainee_id = t.trainee_id
        WHERE 1=1
    `;
    const visible = viewScope(req.user, 's.trainee_id', req.query.section);
    query += visible.sql;
    const params = [...visible.params];

    if (trainee_id) {
        query += ' AND s.trainee_id = ?';
        params.push(requiredId(trainee_id, 'trainee_id'));
    }

    query = applyDateRange(query, params, 's.date_time', start_date, end_date);

    query += ' ORDER BY s.date_time DESC';

    const sessions = prepare(query).all(...params);

    if (wantsPdf(req)) {
        const tz = tzOffsetFrom(req.query);
        const traineeName = trainee_id ? prepare('SELECT full_name FROM trainees WHERE trainee_id = ?').get(Number(trainee_id))?.full_name : null;
        const filters = [
            traineeName ? `Trainee: ${traineeName}` : 'All trainees',
            start_date || end_date ? `Dates: ${start_date ? formatDate(start_date, tz) : 'start'} to ${end_date ? formatDate(new Date(new Date(end_date).getTime() - 1).toISOString(), tz) : 'today'}` : 'All dates',
        ];
        const doc = startReport(res, { filename: `life_sessions_${fileDate()}.pdf`, title: 'Session Report', filters, tzOffsetMin: tz });
        const rows = sessions.map(row => ({ ...row, counts: safeJson(row.counts), procedure_steps: safeJson(row.procedure_steps) }));
        const passes = rows.filter(row => row.result === 'Pass').length;
        const avg = rows.length ? rows.reduce((sum, row) => sum + (row.accuracy_pct || 0), 0) / rows.length : null;
        summaryRow(doc, [
            ['Sessions', String(rows.length)],
            ['Average accuracy', avg === null ? '—' : `${avg.toFixed(1)}%`],
            ['Passed', rows.length ? `${passes} (${Math.round((passes / rows.length) * 100)}%)` : '—'],
            ['Self-practice', String(rows.filter(row => row.counts.self_practice === 1).length)],
        ]);
        table(doc, [
            { label: 'Date / time', width: 1.5, value: row => formatDateTime(row.date_time, tz) },
            { label: 'Trainee', width: 1.6, bold: true, value: row => row.trainee_name + (sessionTypeLabel(row.counts) === 'Supervised' ? '' : ` (${sessionTypeLabel(row.counts).toLowerCase()})`) },
            { label: 'Organization', width: 1.0, value: row => row.organization || '—' },
            { label: 'Duration', width: 0.7, align: 'right', value: row => duration(row.duration_sec) },
            { label: 'Compressions', width: 0.9, align: 'right', value: row => String(row.total_compressions ?? 0) },
            { label: 'Avg BPM', width: 0.7, align: 'right', value: row => fixed1(row.avg_bpm) },
            { label: 'Elbow lock', width: 0.8, align: 'right', value: row => `${fixed1(row.elbow_lock_pct)}%` },
            { label: 'Accuracy', width: 0.8, align: 'right', bold: true, value: row => `${fixed1(row.accuracy_pct)}%` },
            { label: 'Procedure', width: 0.8, align: 'right', value: row => (row.counts.procedure_pct === undefined ? '—' : `${Math.round(row.counts.procedure_pct)}%`) },
            { label: 'CCF', width: 0.6, align: 'right', value: row => (row.counts.ccf_pct === undefined ? '—' : `${Math.round(row.counts.ccf_pct)}%`) },
            { label: 'Result', width: 1.4, bold: true, value: row => row.result, color: resultColor },
        ], rows);

        // Procedure adherence across sessions (paper 3.10): how often each item was missed.
        if (rows.length) {
            heading(doc, 'Procedure adherence: how often each item was missed');
            const perItem = PROCEDURE_ITEMS.map(([key, label]) => {
                const applicable = rows.map(row => procedureItems(row)[key]).filter(value => value !== null);
                const missed = applicable.filter(value => value === false).length;
                return { label, applicable: applicable.length, missed };
            }).filter(item => item.applicable > 0);
            table(doc, [
                { label: 'Procedure item', width: 3, value: item => item.label },
                { label: 'Sessions where it applies', width: 1.2, align: 'right', value: item => String(item.applicable) },
                { label: 'Missed', width: 0.8, align: 'right', bold: true, value: item => String(item.missed), color: item => (item.missed ? COLORS.crimson : COLORS.green) },
                { label: 'Missed %', width: 0.8, align: 'right', value: item => `${Math.round((item.missed / item.applicable) * 100)}%` },
            ], perItem);

            const withFps = rows.filter(row => Number(row.counts.fps) > 0);
            if (withFps.length) {
                const mean = values => values.reduce((a, b) => a + b, 0) / values.length;
                heading(doc, 'Performance (recorded automatically)');
                summaryRow(doc, [
                    ['Average frame rate', `${mean(withFps.map(row => Number(row.counts.fps))).toFixed(1)} FPS`],
                    ['Lowest session frame rate', `${Math.min(...withFps.map(row => Number(row.counts.fps))).toFixed(1)} FPS`],
                    ['Average inference time', `${mean(withFps.map(row => Number(row.counts.latency_ms) || 0)).toFixed(1)} ms`],
                ]);
            }
        }
        return finishReport(doc);
    }

    // CSV: one row per session with everything Chapter 4 analyses (paper 3.10): compression
    // scores, CPR mode, procedure adherence item by item, and frame rate / inference time.
    const columns = {
        session_id: 'Session ID',
        date_time: 'Date/Time',
        trainee_id: 'Trainee ID',
        trainee_name: 'Trainee',
        organization: 'Organization',
        session_type: 'Session Type',
        duration_sec: 'Duration (sec)',
        total_compressions: 'Total Compressions',
        correct: 'Correct',
        incorrect: 'Incorrect',
        unscorable: 'Elbow Not Visible',
        avg_bpm: 'Avg BPM',
        elbow_lock_pct: 'Elbow Lock %',
        accuracy_pct: 'Accuracy %',
        result: 'Result',
        victim: 'Victim',
        rescuers: 'Rescuers',
        cpr_mode: 'CPR Mode',
        breath_cycles: 'Cycles Completed',
        skipped_breaths: 'Skipped Breaths',
        long_pauses: 'Pauses Over 10 s',
        hands_stacked_pct: 'Hands Stacked %',
        aed_shocks: 'AED Shocks',
        procedure_pct: 'Procedure %',
        ccf_pct: 'Compression Fraction %',
        test_mode: 'Test Mode (no cues)',
        ...Object.fromEntries(PROCEDURE_ITEMS.map(([key, label]) => [`item_${key}`, label])),
        missed_items: 'Missed Items',
        ...Object.fromEntries(OBSERVATION_ITEMS.map(([key, label]) => [`obs_${key}`, `Trainer: ${label}`])),
        obs_note: 'Trainer Note',
        obs_by: 'Observed By',
        avg_fps: 'Avg FPS',
        inference_ms: 'Avg Inference (ms)',
    };
    const yesNo = value => (value === null ? 'N/A' : value ? 'Yes' : 'No');
    const blankIfMissing = value => (value === undefined || value === null ? '' : value);
    sendCsv(res, 'life_sessions_export.csv', columns, sessions.map(({ counts: countsText, procedure_steps: stepsText, observation: observationText, ...row }) => {
        const counts = safeJson(countsText);
        const observation = safeJson(observationText);
        const session = { ...row, counts, procedure_steps: safeJson(stepsText) };
        const items = procedureItems(session);
        const handsOnly = counts.hands_only === 1;
        return {
            ...row,
            session_type: sessionTypeLabel(counts),
            correct: blankIfMissing(counts.correct),
            incorrect: blankIfMissing(counts.incorrect),
            unscorable: blankIfMissing(counts.unscorable),
            victim: ['Adult', 'Child', 'Infant'][counts.victim_type] ?? '',
            rescuers: blankIfMissing(counts.rescuers),
            cpr_mode: counts.hands_only === undefined ? '' : handsOnly ? 'Hands-only' : `${counts.compressions_per_cycle || 30}:2`,
            breath_cycles: handsOnly ? '' : blankIfMissing(counts.breath_cycles),
            skipped_breaths: handsOnly ? '' : blankIfMissing(counts.skipped_breaths),
            long_pauses: blankIfMissing(counts.long_pauses),
            hands_stacked_pct: blankIfMissing(counts.hands_stacked_pct),
            aed_shocks: blankIfMissing(counts.aed_shocks),
            procedure_pct: blankIfMissing(counts.procedure_pct),
            ccf_pct: blankIfMissing(counts.ccf_pct),
            test_mode: counts.test_mode === 1 ? 'Yes' : 'No',
            ...Object.fromEntries(PROCEDURE_ITEMS.map(([key]) => [`item_${key}`, yesNo(items[key])])),
            missed_items: missedItems(session).join('; '),
            ...Object.fromEntries(OBSERVATION_ITEMS.map(([key]) => [`obs_${key}`, typeof observation[key] === 'boolean' ? (observation[key] ? 'Yes' : 'No') : ''])),
            obs_note: observation.note || '',
            obs_by: observation.observer || '',
            avg_fps: blankIfMissing(counts.fps),
            inference_ms: blankIfMissing(counts.latency_ms),
        };
    }));
});

/**
 * GET /api/export/analytics?days=&organization=&format=pdf|csv&tz_offset_min=
 * The Analytics page as a printable report (PDF) or a table of every figure (CSV).
 */
router.get('/analytics', trainerOrAdmin, (req, res) => {
    const organization = req.query.organization ? String(req.query.organization).slice(0, 120) : null;
    const data = analyticsFor(req.query.days ?? '30', req.query, organization, req.user);
    const { practice, actual } = data.summary;
    const rangeText = data.range_days ? `Last ${data.range_days} days` : 'All time';
    const pctText = value => (value === null || value === undefined ? '—' : `${Number(value).toFixed(1)}%`);
    const plain = value => (value === null || value === undefined ? '—' : String(value));
    const diff = (a, b, unit = ' pts') => (a === null || b === null || a === undefined || b === undefined ? '—' : `${a - b >= 0 ? '+' : ''}${(a - b).toFixed(1)}${unit}`);
    const measures = [
        ['Sessions', practice.sessions, actual.sessions, plain, null],
        ['Trainees', practice.trainees, actual.trainees, plain, null],
        ['Average accuracy', practice.avg_accuracy, actual.avg_accuracy, pctText, ' pts'],
        ['Best accuracy', practice.best_accuracy, actual.best_accuracy, pctText, ' pts'],
        ['Pass rate', practice.pass_rate, actual.pass_rate, pctText, ' pts'],
        ['Elbows locked', practice.elbow_lock_pct, actual.elbow_lock_pct, pctText, ' pts'],
        [`Rate on target (${data.bpm_min}–${data.bpm_max}/min)`, practice.rate_in_target_pct, actual.rate_in_target_pct, pctText, ' pts'],
        ['Average rate (/min)', practice.avg_bpm, actual.avg_bpm, plain, ''],
        ['Compression fraction', practice.ccf_pct, actual.ccf_pct, pctText, ' pts'],
        ['Procedure score', practice.procedure_pct, actual.procedure_pct, pctText, ' pts'],
        ['Not scorable', practice.unscorable_pct, actual.unscorable_pct, pctText, ' pts'],
        ['Test-mode sessions', practice.test_mode_sessions, actual.test_mode_sessions, plain, null],
    ];
    const fileStem = `life_analytics_${data.range_days || 'all'}d_${fileDate()}`;

    if (wantsPdf(req)) {
        const tz = tzOffsetFrom(req.query);
        const doc = startReport(res, {
            filename: `${fileStem}.pdf`, title: 'Analytics: Self-practice vs Actual',
            filters: [`${rangeText} (${data.from} to ${data.to})`, organization ? `Organization: ${organization}` : 'All organizations'],
            tzOffsetMin: tz,
        });
        summaryRow(doc, [
            ['Self-practice sessions', String(practice.sessions)],
            ['Actual sessions', `${actual.sessions} (${data.actual_breakdown.supervised} by trainers, ${data.actual_breakdown.trainee_recorded} by trainees)`],
            ['Accuracy gap (actual − practice)', diff(actual.avg_accuracy, practice.avg_accuracy)],
            ['Trainees with both', `${data.comparison.trainees_with_both} (${data.comparison.better_in_actual} better in actual)`],
        ]);
        heading(doc, 'All figures');
        table(doc, [
            { label: 'Measure', width: 2.4, bold: true, value: m => m[0] },
            { label: 'Self-practice', width: 1, align: 'right', value: m => m[3](m[1]) },
            { label: 'Actual', width: 1, align: 'right', value: m => m[3](m[2]) },
            { label: 'Difference', width: 1, align: 'right', value: m => (m[4] === null ? '—' : diff(m[2], m[1], m[4])) },
        ], measures);
        heading(doc, 'Coached vs test mode (no coaching cues)');
        const { coached, test } = data.coaching_modes;
        table(doc, [
            { label: 'Measure', width: 2.4, bold: true, value: m => m[0] },
            { label: 'Coached', width: 1, align: 'right', value: m => m[1](coached) },
            { label: 'Test mode', width: 1, align: 'right', value: m => m[1](test) },
        ], [
            ['Sessions', s => String(s.sessions)],
            ['Average accuracy', s => pctText(s.avg_accuracy)],
            ['Pass rate', s => pctText(s.pass_rate)],
            ['Elbows locked', s => pctText(s.elbow_lock_pct)],
            ['Rate on target', s => pctText(s.rate_in_target_pct)],
            ['Compression fraction', s => pctText(s.ccf_pct)],
        ]);
        if (data.observations.some(o => o.practice_observed + o.actual_observed > 0)) {
            heading(doc, 'Trainer observations (adequate, % of observed sessions)');
            table(doc, [
                { label: 'Item', width: 2.4, bold: true, value: o => o.label },
                { label: 'Self-practice', width: 1, align: 'right', value: o => (o.practice_observed ? `${pctText(o.practice)} of ${o.practice_observed}` : '—') },
                { label: 'Actual', width: 1, align: 'right', value: o => (o.actual_observed ? `${pctText(o.actual)} of ${o.actual_observed}` : '—') },
            ], data.observations);
        }
        heading(doc, 'Score distribution (% of each kind of session)');
        table(doc, [
            { label: 'Accuracy band', width: 2, value: b => b.band },
            { label: 'Self-practice', width: 1, align: 'right', value: b => `${b.practice.toFixed(1)}% (${b.practice_count})` },
            { label: 'Actual', width: 1, align: 'right', value: b => `${b.actual.toFixed(1)}% (${b.actual_count})` },
        ], data.accuracy_distribution);
        if (data.missed_items.length) {
            heading(doc, 'Missed procedure steps (% of sessions where the step applied)');
            table(doc, [
                { label: 'Step', width: 3, value: m => m.label },
                { label: 'Self-practice', width: 1, align: 'right', value: m => (m.practice === null ? '—' : `${m.practice.toFixed(1)}%`) },
                { label: 'Actual', width: 1, align: 'right', value: m => (m.actual === null ? '—' : `${m.actual.toFixed(1)}%`) },
            ], data.missed_items);
        }
        heading(doc, 'Actual-session accuracy by amount of practice');
        table(doc, [
            { label: 'Practice', width: 1.6, value: b => b.bucket },
            { label: 'Trainees', width: 1, align: 'right', value: b => String(b.trainees) },
            { label: 'Actual accuracy', width: 1, align: 'right', value: b => pctText(b.avg_actual_accuracy) },
            { label: 'Actual pass rate', width: 1, align: 'right', value: b => pctText(b.actual_pass_rate) },
        ], data.practice_effect);
        heading(doc, 'Trainees');
        table(doc, [
            { label: 'Trainee', width: 1.8, bold: true, value: t => t.full_name },
            { label: 'Organization', width: 1.4, value: t => t.organization || '—' },
            { label: 'Self-practice', width: 0.8, align: 'right', value: t => String(t.practice_sessions) },
            { label: 'Practice avg', width: 0.8, align: 'right', value: t => pctText(t.practice_avg) },
            { label: 'Actual', width: 0.7, align: 'right', value: t => String(t.actual_sessions) },
            { label: 'Actual avg', width: 0.8, align: 'right', value: t => pctText(t.actual_avg) },
            { label: 'Gap', width: 0.8, align: 'right', bold: true, value: t => (t.gap === null ? '—' : `${t.gap > 0 ? '+' : ''}${t.gap.toFixed(1)} pts`), color: t => (t.gap === null ? COLORS.muted : t.gap >= 0 ? COLORS.green : COLORS.crimson) },
        ], data.trainees);
        return finishReport(doc);
    }

    // CSV: one table, section | measure | self-practice | actual.
    const rows = [
        ...measures.map(m => ({ section: 'Summary', measure: m[0], practice: m[1] ?? '', actual: m[2] ?? '' })),
        ...['coached', 'test'].flatMap(mode => [
            ['Sessions', 'sessions'], ['Average accuracy %', 'avg_accuracy'], ['Pass rate %', 'pass_rate'], ['Compression fraction %', 'ccf_pct'],
        ].map(([label, key]) => ({ section: mode === 'coached' ? 'Coached' : 'Test mode', measure: label, practice: '', actual: data.coaching_modes[mode][key] ?? '' }))),
        ...data.observations.map(o => ({ section: 'Trainer observation (adequate %)', measure: o.label, practice: o.practice ?? '', actual: o.actual ?? '' })),
        ...data.accuracy_distribution.map(b => ({ section: 'Score distribution (% of sessions)', measure: b.band, practice: b.practice, actual: b.actual })),
        ...data.rate_bands.map(b => ({ section: 'Compression rate (% of sessions)', measure: b.band, practice: b.practice, actual: b.actual })),
        ...data.missed_items.map(m => ({ section: 'Missed procedure step (%)', measure: m.label, practice: m.practice ?? '', actual: m.actual ?? '' })),
        ...data.weekdays.map(d => ({ section: 'Sessions by weekday', measure: d.day, practice: d.practice, actual: d.actual })),
        ...data.trend.map(t => ({ section: `Accuracy over time (${data.granularity} from)`, measure: t.start, practice: t.practice_accuracy ?? '', actual: t.actual_accuracy ?? '' })),
        ...data.practice_effect.map(b => ({ section: 'Actual accuracy by practice amount', measure: `${b.bucket} (${b.trainees} trainees)`, practice: '', actual: b.avg_actual_accuracy ?? '' })),
        ...data.trainees.map(t => ({ section: 'Trainee average accuracy', measure: t.full_name, practice: t.practice_avg ?? '', actual: t.actual_avg ?? '' })),
    ];
    sendCsv(res, `${fileStem}.csv`, { section: 'Section', measure: 'Measure', practice: 'Self-practice', actual: 'Actual' }, rows);
});

/**
 * GET /api/export/class-report?organization=&format=pdf|csv (staff)
 * One row per active trainee of a class (organization): sessions, best and latest accuracy,
 * compression fraction, knowledge quiz, competency status and open practice assignments.
 */
/** "Section: BSN 2-A" for report headers: the chosen section, or the trainer's own sections. */
function sectionLabel(req) {
    const filter = req.query.section;
    if (filter === 'none') return 'Section: none';
    if (filter && Number(filter)) {
        const name = prepare('SELECT name FROM sections WHERE section_id = ?').get(Number(filter))?.name;
        if (name) return `Section: ${name}`;
    }
    if (req.user.role === 'trainer') {
        const names = prepare('SELECT name FROM sections WHERE trainer_id = ? ORDER BY name COLLATE NOCASE').all(req.user.userId).map(row => row.name);
        if (names.length) return `${names.length === 1 ? 'Section' : 'Sections'}: ${names.join(', ')}`;
    }
    return null;
}

router.get('/class-report', trainerOrAdmin, (req, res) => {
    const organization = req.query.organization ? String(req.query.organization).trim().slice(0, 200) : '';
    const overview = competencyOverview(organization, req.user, req.query.section);
    const mean = list => (list.length ? Math.round((list.reduce((sum, value) => sum + value, 0) / list.length) * 10) / 10 : null);
    const rows = overview.trainees.map(trainee => {
        const sessions = traineeSessions(trainee.trainee_id);
        const latest = sessions[sessions.length - 1];
        const ccf = sessions.filter(s => s.counts.ccf_pct !== undefined).map(s => Number(s.counts.ccf_pct));
        const c = trainee.competency;
        return {
            full_name: trainee.full_name,
            organization: trainee.organization || '',
            sessions: sessions.length,
            actual: sessions.filter(s => !s.counts.self_practice).length,
            practice: sessions.filter(s => s.counts.self_practice).length,
            best_accuracy: sessions.length ? Math.max(...sessions.map(s => Number(s.accuracy_pct) || 0)) : null,
            latest_accuracy: latest ? Number(latest.accuracy_pct) : null,
            latest_date: latest?.date_time ?? null,
            avg_ccf: mean(ccf),
            quiz_best: c.best_quiz_pct,
            status: c.label,
            status_key: c.status,
            valid_until: c.expires_at,
            remaining: c.criteria.filter(item => !item.met).map(item => item.label).join('; '),
            open_assignments: trainee.open_assignments,
            overdue_assignments: trainee.overdue_assignments,
        };
    });
    const s = overview.summary;
    const stem = `life_class_report_${(organization || 'all').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'class'}_${fileDate()}`;
    const pct = value => (value === null || value === undefined ? '—' : `${Number(value).toFixed(1)}%`);

    if (wantsPdf(req)) {
        const tz = tzOffsetFrom(req.query);
        const doc = startReport(res, {
            filename: `${stem}.pdf`, title: 'Class Report: Competency and Progress',
            filters: [
                organization ? `Organization: ${organization}` : 'All organizations',
                sectionLabel(req),
                `Competency valid for ${overview.refresher_days} days`,
            ].filter(Boolean),
            tzOffsetMin: tz,
        });
        summaryRow(doc, [
            ['Trainees', String(s.trainees)],
            ['Competent', `${s.competent + s.due_soon} (${s.trainees ? Math.round(((s.competent + s.due_soon) / s.trainees) * 100) : 0}%)`],
            ['Refresher due', `${s.refresher_due} now · ${s.due_soon} soon`],
            ['In training / not started', `${s.in_training} / ${s.not_started}`],
            ['Average quiz (best)', pct(mean(rows.filter(r => r.quiz_best !== null).map(r => r.quiz_best)))],
        ]);
        heading(doc, 'Trainees');
        table(doc, [
            { label: 'Trainee', width: 1.6, bold: true, value: r => r.full_name },
            { label: 'Sessions (actual / practice)', width: 1.1, align: 'right', value: r => `${r.sessions} (${r.actual} / ${r.practice})` },
            { label: 'Best', width: 0.6, align: 'right', value: r => pct(r.best_accuracy) },
            { label: 'Latest', width: 0.6, align: 'right', value: r => pct(r.latest_accuracy) },
            { label: 'Last session', width: 0.9, value: r => (r.latest_date ? formatDate(r.latest_date, tz) : '—') },
            { label: 'CCF', width: 0.5, align: 'right', value: r => (r.avg_ccf === null ? '—' : `${Math.round(r.avg_ccf)}%`) },
            { label: 'Quiz', width: 0.5, align: 'right', value: r => (r.quiz_best === null ? '—' : `${Math.round(r.quiz_best)}%`) },
            { label: 'Competency', width: 1.1, bold: true, value: r => r.status, color: r => (r.status_key === 'competent' ? COLORS.green : r.status_key === 'due_soon' || r.status_key === 'refresher_due' ? COLORS.crimson : undefined) },
            { label: 'Valid until', width: 0.8, value: r => (r.valid_until ? formatDate(r.valid_until, tz) : '—') },
            { label: 'Assignments', width: 0.8, align: 'right', value: r => (r.open_assignments ? `${r.open_assignments} open${r.overdue_assignments ? `, ${r.overdue_assignments} late` : ''}` : '—') },
        ], rows, { emptyText: 'No active trainees in this class.' });
        const pending = rows.filter(r => r.remaining);
        if (pending.length) {
            heading(doc, 'Still needed for competency');
            table(doc, [
                { label: 'Trainee', width: 1.4, bold: true, value: r => r.full_name },
                { label: 'Requirements not yet met', width: 5, value: r => r.remaining },
            ], pending);
        }
        return finishReport(doc);
    }

    sendCsv(res, `${stem}.csv`, {
        full_name: 'Trainee', organization: 'Organization', sessions: 'Sessions', actual: 'Actual sessions', practice: 'Self-practice sessions',
        best_accuracy: 'Best accuracy %', latest_accuracy: 'Latest accuracy %', latest_date: 'Last session', avg_ccf: 'Avg compression fraction %',
        quiz_best: 'Best quiz score %', status: 'Competency', valid_until: 'Valid until', remaining: 'Requirements not yet met',
        open_assignments: 'Open assignments', overdue_assignments: 'Overdue assignments',
    }, rows.map(r => ({ ...r, best_accuracy: r.best_accuracy ?? '', latest_accuracy: r.latest_accuracy ?? '', latest_date: r.latest_date ?? '', avg_ccf: r.avg_ccf ?? '', quiz_best: r.quiz_best ?? '', valid_until: r.valid_until ?? '' })));
});

/**
 * GET /api/export/trainees
 * Export trainees as CSV
 */
router.get('/trainees', trainerOrAdmin, (req, res) => {
    const visible = viewScope(req.user, 'trainee_id', req.query.section);
    const trainees = prepare(`
        SELECT
            trainee_id,
            full_name,
            organization,
            notes,
            consent_given,
            is_active,
            date_registered,
            (SELECT name FROM sections WHERE sections.section_id = trainees.section_id) AS section
        FROM trainees
        WHERE 1=1${visible.sql}
        ORDER BY date_registered DESC
    `).all(...visible.params);

    if (wantsPdf(req)) {
        const tz = tzOffsetFrom(req.query);
        const accounts = new Map(prepare("SELECT trainee_id, username, is_active FROM users WHERE role = 'trainee'").all().map(a => [a.trainee_id, a]));
        const counts = new Map(prepare('SELECT trainee_id, COUNT(*) AS n FROM sessions GROUP BY trainee_id').all().map(c => [c.trainee_id, c.n]));
        const doc = startReport(res, { filename: `life_trainees_${fileDate()}.pdf`, title: 'Trainee List', filters: ['All trainees'], tzOffsetMin: tz });
        summaryRow(doc, [
            ['Trainees', String(trainees.length)],
            ['Active', String(trainees.filter(t => t.is_active).length)],
            ['Consent recorded', String(trainees.filter(t => t.consent_given).length)],
            ['With sign-in', String(trainees.filter(t => accounts.has(t.trainee_id)).length)],
        ]);
        table(doc, [
            { label: 'Name', width: 1.6, bold: true, value: t => t.full_name },
            { label: 'Organization', width: 1.4, value: t => t.organization || '—' },
            { label: 'Section', width: 0.9, value: t => t.section || '—' },
            { label: 'Consent', width: 0.7, value: t => (t.consent_given ? 'Given' : 'Pending'), color: t => (t.consent_given ? COLORS.green : COLORS.crimson) },
            { label: 'Status', width: 0.7, value: t => (t.is_active ? 'Active' : 'Inactive') },
            { label: 'Sign-in', width: 1.2, value: t => accounts.get(t.trainee_id)?.username || '—' },
            { label: 'Sessions', width: 0.7, align: 'right', value: t => String(counts.get(t.trainee_id) || 0) },
            { label: 'Registered', width: 0.9, value: t => formatDate(t.date_registered, tz) },
            { label: 'Notes', width: 1.6, value: t => t.notes || '' },
        ], trainees);
        return finishReport(doc);
    }

    const columns = {
        trainee_id: 'Trainee ID',
        full_name: 'Full Name',
        organization: 'Organization',
        section: 'Section',
        notes: 'Notes',
        consent_given: 'Consent Given',
        is_active: 'Active',
        date_registered: 'Date Registered'
    };

    sendCsv(res, 'life_trainees_export.csv', columns, trainees.map(trainee => ({
        ...trainee,
        consent_given: trainee.consent_given ? 'Yes' : 'No',
        is_active: trainee.is_active ? 'Yes' : 'No'
    })));
});

const settingValue = (key, fallback) => {
    const value = Number(prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value);
    return Number.isFinite(value) ? value : fallback;
};

/** "1,2,3" (or repeated ids=) -> distinct positive ids, 1..200 of them. */
function idList(value) {
    const raw = (Array.isArray(value) ? value.join(',') : String(value ?? '')).split(',').map(v => v.trim()).filter(Boolean);
    if (raw.length === 0) return [];
    if (raw.length > 200) return null;
    return [...new Set(raw.map(v => requiredId(v, 'ids')))];
}

/**
 * GET /api/export/session-data?ids=1,2,3&format=pdf|csv&tz_offset_min=
 * The actual recorded data of the chosen sessions (History: one session or a selection).
 * PDF: per session, the results, the BPM and elbow-angle graphs over time and the
 * per-compression table. CSV: one row per compression with its session's results.
 * Sessions the user may not see are left out (as if they did not exist).
 */
router.get('/session-data', trainerOrAdmin, (req, res) => {
    const ids = idList(req.query.ids);
    if (ids === null) return res.status(400).json({ error: 'At most 200 sessions at a time' });
    if (ids.length === 0) return res.status(400).json({ error: 'Choose at least one session (ids=1,2,3)' });
    const findSession = prepare(`
        SELECT s.*, t.full_name AS trainee_name, t.organization
        FROM sessions s JOIN trainees t ON s.trainee_id = t.trainee_id WHERE s.session_id = ?
    `);
    const findDetails = prepare('SELECT ts, bpm, elbow_angle, elbow_locked FROM session_details WHERE session_id = ? ORDER BY ts');
    const sessions = ids
        .map(id => findSession.get(id))
        .filter(row => row && canSeeTrainee(req.user, row.trainee_id))
        .map(row => ({ ...row, counts: safeJson(row.counts), procedure_steps: safeJson(row.procedure_steps), details: findDetails.all(row.session_id) }))
        .sort((a, b) => String(a.date_time).localeCompare(String(b.date_time)) || a.session_id - b.session_id);
    if (sessions.length === 0) return res.status(404).json({ error: 'Session not found' });

    const bpmMin = settingValue('bpm_min', 100);
    const bpmMax = settingValue('bpm_max', 120);
    const angleThreshold = settingValue('angle_threshold', 160);
    const single = sessions.length === 1;
    const stem = single ? `life_session_${sessions[0].session_id}_data` : `life_sessions_data_${sessions.length}`;

    if (wantsPdf(req)) {
        const tz = tzOffsetFrom(req.query);
        const doc = startReport(res, {
            filename: `${stem}_${fileDate()}.pdf`,
            title: single ? 'Session Data and Graphs' : `Session Data and Graphs (${sessions.length} sessions)`,
            filters: single
                ? [`Session #${sessions[0].session_id}`, sessions[0].trainee_name]
                : [`${sessions.length} sessions`, `${new Set(sessions.map(row => row.trainee_id)).size} trainee(s)`],
            landscape: false,
            tzOffsetMin: tz,
        });
        sessions.forEach((session, index) => {
            if (index > 0) {
                doc.addPage();
                doc.y = doc.page.margins.top;
            }
            const counts = session.counts;
            heading(doc, `Session #${session.session_id} · ${session.trainee_name} · ${formatDateTime(session.date_time, tz)} · ${sessionTypeLabel(counts)}`);
            doc.y += 4;
            summaryRow(doc, [
                ['Result', session.result || '—'],
                ['Accuracy', `${fixed1(session.accuracy_pct)}%`],
                ['Duration', duration(session.duration_sec)],
                ['Compressions', String(session.total_compressions ?? 0)],
            ]);
            summaryRow(doc, [
                ['Correct / incorrect', `${counts.correct ?? '—'} / ${counts.incorrect ?? '—'}`],
                ['Average rate', `${fixed1(session.avg_bpm)} BPM`],
                ['Elbow lock', `${fixed1(session.elbow_lock_pct)}%`],
                ['Compression fraction', counts.ccf_pct === undefined ? '—' : `${Math.round(counts.ccf_pct)}%`],
            ]);
            const missed = missedItems(session);
            doc.font('Helvetica').fontSize(8).fillColor(COLORS.muted).text(safeText([
                counts.procedure_pct === undefined ? null : `Procedure followed: ${Math.round(counts.procedure_pct)}%`,
                missed.length ? `Missed: ${missed.join(', ')}` : null,
                counts.fps ? `Camera: ${fixed1(counts.fps)} frames/s, ${fixed1(counts.latency_ms)} ms per frame` : null,
            ].filter(Boolean).join('   ·   ') || ' '), doc.page.margins.left, doc.y - 4);
            doc.y += 8;

            const details = session.details;
            const start = details[0]?.ts ?? 0;
            const toPoint = key => details.map(d => ({ x: (d.ts - start) / 1000, y: d[key] }));
            lineChart(doc, toPoint('bpm'), {
                title: `Compression rate over time (shaded: target ${bpmMin}–${bpmMax} BPM)`,
                yMin: 60, yMax: 160, band: [bpmMin, bpmMax], color: '#1d6fb8', emptyText: 'No rate readings were recorded.',
            });
            doc.y += 6;
            lineChart(doc, toPoint('elbow_angle'), {
                title: `Elbow angle over time (dashed: lock threshold ${angleThreshold}°)`,
                yMin: 90, yMax: 180, line: angleThreshold, yUnit: '°', color: COLORS.navy, emptyText: 'The elbow was not visible at any compression.',
            });
            doc.y += 8;

            heading(doc, `Per-compression data (${details.length} compressions)`);
            table(doc, [
                { label: '#', width: 0.5, align: 'right', value: (r, i) => String(i + 1) },
                { label: 'Time (s)', width: 0.8, align: 'right', value: r => ((r.ts - start) / 1000).toFixed(1) },
                { label: 'Rate (BPM)', width: 0.9, align: 'right', value: r => fixed1(r.bpm) },
                { label: 'Elbow angle', width: 0.9, align: 'right', value: r => (r.elbow_angle === null ? 'not visible' : `${fixed1(r.elbow_angle)}°`) },
                { label: 'Elbow locked', width: 0.9, value: r => (r.elbow_angle === null ? '—' : r.elbow_locked ? 'Yes' : 'No'), color: r => (r.elbow_angle === null ? COLORS.muted : r.elbow_locked ? COLORS.green : COLORS.crimson) },
                { label: 'Rate in target', width: 0.9, value: r => (r.bpm === null ? '—' : r.bpm >= bpmMin && r.bpm <= bpmMax ? 'Yes' : 'No'), color: r => (r.bpm === null ? COLORS.muted : r.bpm >= bpmMin && r.bpm <= bpmMax ? COLORS.green : COLORS.crimson) },
            ], details, { fontSize: 7.5, emptyText: 'No per-compression data was recorded for this session.' });
        });
        audit(req.user, 'export.session_data', `${sessions.length} session(s) as PDF`, sessions.map(row => `#${row.session_id}`).join(', ').slice(0, 300));
        return finishReport(doc);
    }

    const columns = {
        session_id: 'Session ID',
        date_time: 'Session Date/Time',
        trainee_name: 'Trainee',
        organization: 'Organization',
        session_type: 'Session Type',
        result: 'Result',
        accuracy_pct: 'Session Accuracy %',
        session_avg_bpm: 'Session Avg BPM',
        session_elbow_lock_pct: 'Session Elbow Lock %',
        compression: 'Compression #',
        time_s: 'Time (s)',
        bpm: 'Rate (BPM)',
        elbow_angle: 'Elbow Angle',
        elbow_locked: 'Elbow Locked',
        rate_in_target: 'Rate In Target',
    };
    const rows = sessions.flatMap(session => {
        const start = session.details[0]?.ts ?? 0;
        const base = {
            session_id: session.session_id,
            date_time: session.date_time,
            trainee_name: session.trainee_name,
            organization: session.organization || '',
            session_type: sessionTypeLabel(session.counts),
            result: session.result,
            accuracy_pct: session.accuracy_pct,
            session_avg_bpm: session.avg_bpm,
            session_elbow_lock_pct: session.elbow_lock_pct,
        };
        if (session.details.length === 0) return [{ ...base, compression: '', time_s: '', bpm: '', elbow_angle: '', elbow_locked: '', rate_in_target: '' }];
        return session.details.map((d, i) => ({
            ...base,
            compression: i + 1,
            time_s: ((d.ts - start) / 1000).toFixed(1),
            bpm: d.bpm ?? '',
            elbow_angle: d.elbow_angle ?? 'not visible',
            elbow_locked: d.elbow_angle === null ? '' : d.elbow_locked ? 'Yes' : 'No',
            rate_in_target: d.bpm === null ? '' : d.bpm >= bpmMin && d.bpm <= bpmMax ? 'Yes' : 'No',
        }));
    });
    audit(req.user, 'export.session_data', `${sessions.length} session(s) as CSV`, sessions.map(row => `#${row.session_id}`).join(', ').slice(0, 300));
    sendCsv(res, `${stem}_${fileDate()}.csv`, columns, rows);
});

/**
 * GET /api/export/test-data
 * Export detailed test data (session details) as CSV - Admin only
 */
router.get('/test-data', adminOnly, (req, res) => {
    const { session_id } = req.query;

    let query = `
        SELECT
            sd.detail_id,
            sd.session_id,
            s.date_time,
            t.full_name as trainee_name,
            sd.ts,
            sd.bpm,
            sd.elbow_angle,
            sd.elbow_locked
        FROM session_details sd
        JOIN sessions s ON sd.session_id = s.session_id
        JOIN trainees t ON s.trainee_id = t.trainee_id
        WHERE 1=1
    `;
    const params = [];

    if (session_id) {
        query += ' AND sd.session_id = ?';
        params.push(requiredId(session_id, 'session_id'));
    }

    query += ' ORDER BY sd.session_id, sd.ts';

    const details = prepare(query).all(...params);

    if (wantsPdf(req)) {
        const tz = tzOffsetFrom(req.query);
        const doc = startReport(res, {
            filename: `life_test_data_${fileDate()}.pdf`,
            title: 'Test Data: Per-Compression Results',
            filters: [session_id ? `Session #${session_id}` : 'All sessions', 'For accuracy analysis (Chapter 4)'],
            landscape: false,
            tzOffsetMin: tz,
        });
        const bySession = new Map();
        for (const d of details) {
            if (!bySession.has(d.session_id)) bySession.set(d.session_id, []);
            bySession.get(d.session_id).push(d);
        }
        summaryRow(doc, [
            ['Sessions', String(bySession.size)],
            ['Compressions', String(details.length)],
            // Only compressions where the elbow was visible, as in the app's elbow-lock score.
            ['Elbow locked', (() => {
                const visible = details.filter(d => d.elbow_angle !== null);
                return visible.length ? `${Math.round((visible.filter(d => d.elbow_locked).length / visible.length) * 100)}%` : '—';
            })()],
            ['Elbow not visible', String(details.filter(d => d.elbow_angle === null).length)],
        ]);
        if (bySession.size === 0) table(doc, [{ label: 'Compression', value: () => '' }], []);
        for (const [id, rows] of bySession) {
            heading(doc, `Session #${id} · ${rows[0].trainee_name} · ${formatDateTime(rows[0].date_time, tz)} · ${rows.length} compressions`);
            const start = rows[0].ts;
            table(doc, [
                { label: '#', width: 0.5, align: 'right', value: (r, index) => String(index + 1) },
                { label: 'Time (s)', width: 0.8, align: 'right', value: r => ((r.ts - start) / 1000).toFixed(1) },
                { label: 'BPM', width: 0.8, align: 'right', value: r => fixed1(r.bpm) },
                { label: 'Elbow angle', width: 0.9, align: 'right', value: r => (r.elbow_angle === null ? 'not visible' : `${fixed1(r.elbow_angle)}°`) },
                { label: 'Elbow locked', width: 0.9, value: r => (r.elbow_angle === null ? '—' : r.elbow_locked ? 'Yes' : 'No'), color: r => (r.elbow_angle === null ? COLORS.muted : r.elbow_locked ? COLORS.green : COLORS.crimson) },
                { label: 'Timestamp (ms)', width: 1.2, align: 'right', value: r => String(r.ts) },
            ], rows, { fontSize: 7.5 });
            doc.y += 6;
        }
        return finishReport(doc);
    }

    const columns = {
        detail_id: 'Detail ID',
        session_id: 'Session ID',
        date_time: 'Session Date/Time',
        trainee_name: 'Trainee',
        ts: 'Timestamp (ms)',
        bpm: 'BPM',
        elbow_angle: 'Elbow Angle',
        elbow_locked: 'Elbow Locked'
    };

    sendCsv(res, 'life_test_data_export.csv', columns, details.map(detail => ({
        ...detail,
        elbow_locked: detail.elbow_locked ? 'Yes' : 'No'
    })));
});

/**
 * GET /api/export/certificate/:sessionId
 * Generate Certificate of Practice Completion (HTML)
 */
router.get('/certificate/:sessionId', trainerOrAdmin, (req, res) => {
    const session = prepare(`
        SELECT s.*, t.full_name, t.organization
        FROM sessions s
        JOIN trainees t ON s.trainee_id = t.trainee_id
        WHERE s.session_id = ?
    `).get(requiredId(req.params.sessionId, 'Session ID'));

    if (!session || !canSeeTrainee(req.user, session.trainee_id)) {
        return res.status(404).json({ error: 'Session not found' });
    }

    if (wantsPdf(req)) return sendCertificatePdf(req, res, session);

    // The viewer's local date (?tz_offset_min=), not the server's: online the server runs in UTC,
    // which would show the previous day for morning sessions in the Philippines.
    const date = escapeHtml(formatDate(session.date_time, tzOffsetFrom(req.query), true));
    const fixed = value => escapeHtml(Number(value || 0).toFixed(1));
    const name = escapeHtml(session.full_name);
    const organization = session.organization ? escapeHtml(session.organization) : '';
    const logo = certificateLogo();

    const html = `
<!DOCTYPE html>
<html>
<head>
    <meta charset="UTF-8">
    <title>Certificate of Practice Completion</title>
    <style>
        @page { size: A4 landscape; margin: 10mm; }
        body { font-family: 'Georgia', serif; margin: 0; padding: 40px; background: #f5f6fa; color: #0f2240; }
        .certificate { max-width: 860px; margin: 0 auto; background: white; padding: 56px 64px; border: 6px solid #0a2e56; box-shadow: 0 0 20px rgba(2,22,64,0.12); position: relative; }
        .certificate::before { content: ''; position: absolute; top: 14px; left: 14px; right: 14px; bottom: 14px; border: 2px solid #e3b657; pointer-events: none; }
        .header { text-align: center; margin-bottom: 24px; }
        .emblem { width: 120px; height: 120px; display: block; margin: 0 auto 12px; }
        .logo { font-size: 28px; font-weight: bold; color: #0a2e56; margin-bottom: 6px; letter-spacing: 3px; }
        .logo span { color: #a81638; }
        .subtitle { font-size: 14px; color: #8a6420; text-transform: uppercase; letter-spacing: 2px; }
        .title { text-align: center; font-size: 34px; font-weight: bold; color: #a81638; margin: 24px 0; text-transform: uppercase; letter-spacing: 3px; }
        .title::after { content: ''; display: block; width: 120px; height: 3px; background: #e3b657; margin: 14px auto 0; }
        .recipient { text-align: center; font-size: 22px; color: #0f2240; margin: 12px 0; }
        .recipient-name { font-weight: bold; color: #0a2e56; border-bottom: 2px solid #e3b657; padding: 0 8px; }
        .details { margin-top: 36px; display: grid; grid-template-columns: repeat(3, 1fr); gap: 14px; }
        .detail { padding: 14px; background: #f5f6fa; border-left: 4px solid #0a2e56; border-radius: 4px; }
        .detail-label { font-size: 11px; text-transform: uppercase; color: #5b6880; letter-spacing: 1px; }
        .detail-value { font-size: 18px; font-weight: bold; color: #0a2e56; margin-top: 4px; }
        .footer { margin-top: 36px; text-align: center; }
        .disclaimer { font-size: 12px; color: #5b6880; margin-top: 16px; font-style: italic; }
        .signatures { display: flex; justify-content: space-between; margin-top: 56px; }
        .signature { text-align: center; width: 220px; }
        .signature-line { border-top: 1px solid #0f2240; padding-top: 5px; font-size: 14px; color: #0f2240; }
        @media print { body { background: white; padding: 0; } .certificate { box-shadow: none; } }
    </style>
</head>
<body>
    <div class="certificate">
        <div class="header">
            ${logo ? `<img class="emblem" src="${logo}" alt="Project L.I.F.E. emblem">` : ''}
            <div class="logo">PROJECT L.I.F.E<span>.</span></div>
            <div class="subtitle">Localized Intelligent First-aid Evaluator</div>
        </div>
        <div class="title">Certificate of Practice Completion</div>
        <div class="recipient">This certifies that <span class="recipient-name">${name}</span></div>
        <div class="recipient">has completed a CPR practice session</div>
        <div class="recipient">on <strong>${date}</strong></div>

        <div class="details">
            <div class="detail">
                <div class="detail-label">Session Duration</div>
                <div class="detail-value">${escapeHtml(session.duration_sec)} seconds</div>
            </div>
            <div class="detail">
                <div class="detail-label">Total Compressions</div>
                <div class="detail-value">${escapeHtml(session.total_compressions)}</div>
            </div>
            <div class="detail">
                <div class="detail-label">Average BPM</div>
                <div class="detail-value">${fixed(session.avg_bpm)}</div>
            </div>
            <div class="detail">
                <div class="detail-label">Elbow Lock %</div>
                <div class="detail-value">${fixed(session.elbow_lock_pct)}%</div>
            </div>
            <div class="detail">
                <div class="detail-label">Accuracy Score</div>
                <div class="detail-value">${fixed(session.accuracy_pct)}%</div>
            </div>
            <div class="detail">
                <div class="detail-label">Result</div>
                <div class="detail-value">${escapeHtml(session.result)}</div>
            </div>
            ${organization ? `
            <div class="detail">
                <div class="detail-label">Organization</div>
                <div class="detail-value">${organization}</div>
            </div>
            ` : ''}
        </div>

        <div class="footer">
            <div class="disclaimer">Training aid only. Not a medical device. This certificate confirms practice session completion only and does not constitute CPR certification.</div>
        </div>

        <div class="signatures">
            <div class="signature">
                <div class="signature-line">Trainer Signature</div>
            </div>
            <div class="signature">
                <div class="signature-line">Date: ${date}</div>
            </div>
        </div>
    </div>
</body>
</html>
    `;

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Content-Disposition', attachmentHeader(`certificate_${session.full_name.replace(/\s+/g, '_')}_${session.session_id}.html`));
    res.send(html);
});

/**
 * Certificate of Practice Completion as a one-page landscape A4 PDF.
 */
export function sendCertificatePdf(req, res, session) {
    const tz = tzOffsetFrom(req.query);
    const PDFDocument = PDFDocumentCtor;
    const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 0, info: { Title: 'Certificate of Practice Completion', Author: 'Project L.I.F.E.' } });
    const safeName = session.full_name.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'trainee';
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', attachmentHeader(`certificate_${safeName}_${session.session_id}.pdf`));
    doc.pipe(res);

    const W = doc.page.width;
    const H = doc.page.height;
    doc.rect(18, 18, W - 36, H - 36).lineWidth(6).strokeColor(COLORS.navy).stroke();
    doc.rect(32, 32, W - 64, H - 64).lineWidth(1.5).strokeColor(COLORS.gold).stroke();

    const center = (text, y, { font = 'Helvetica', size = 12, color = COLORS.text, spacing = 0 } = {}) =>
        doc.font(font).fontSize(size).fillColor(color).text(safeText(text), 60, y, { width: W - 120, align: 'center', characterSpacing: spacing });

    const emblem = logo();
    if (emblem) doc.image(emblem, W / 2 - 42, 48, { width: 84, height: 84 });
    center('PROJECT L.I.F.E.', 140, { font: 'Helvetica-Bold', size: 20, color: COLORS.navy, spacing: 2 });
    center('LOCALIZED INTELLIGENT FIRST-AID EVALUATOR', 165, { size: 9, color: COLORS.goldDark, spacing: 1.5 });
    center('CERTIFICATE OF PRACTICE COMPLETION', 190, { font: 'Times-Bold', size: 26, color: COLORS.crimson, spacing: 2 });
    doc.moveTo(W / 2 - 60, 226).lineTo(W / 2 + 60, 226).lineWidth(2).strokeColor(COLORS.gold).stroke();

    center('This certifies that', 240, { font: 'Times-Roman', size: 15 });
    center(session.full_name, 260, { font: 'Times-Bold', size: 26, color: COLORS.navy });
    const nameWidth = Math.min(doc.widthOfString(safeText(session.full_name)) + 30, W - 200);
    doc.moveTo(W / 2 - nameWidth / 2, 292).lineTo(W / 2 + nameWidth / 2, 292).lineWidth(1.2).strokeColor(COLORS.gold).stroke();
    center(`has completed a CPR practice session on ${formatDate(session.date_time, tz, true)}`, 300, { font: 'Times-Roman', size: 14 });

    const details = [
        ['Session duration', duration(session.duration_sec)],
        ['Total compressions', String(session.total_compressions ?? 0)],
        ['Average rate', `${fixed1(session.avg_bpm)} per min`],
        ['Elbow lock', `${fixed1(session.elbow_lock_pct)}%`],
        ['Accuracy score', `${fixed1(session.accuracy_pct)}%`],
        ['Result', session.result],
    ];
    if (session.organization) details.push(['Organization', session.organization]);
    const cols = 3;
    const boxW = 210;
    const boxH = 38;
    const gap = 12;
    const gridW = cols * boxW + (cols - 1) * gap;
    const gridX = (W - gridW) / 2;
    details.forEach(([label, value], i) => {
        const x = gridX + (i % cols) * (boxW + gap);
        const y = 334 + Math.floor(i / cols) * (boxH + 8);
        doc.rect(x, y, boxW, boxH).fillColor('#f5f6fa').fill();
        doc.rect(x, y, 4, boxH).fillColor(COLORS.navy).fill();
        doc.font('Helvetica').fontSize(7.5).fillColor(COLORS.muted).text(safeText(label).toUpperCase(), x + 12, y + 7, { width: boxW - 18, characterSpacing: 0.6 });
        doc.font('Helvetica-Bold').fontSize(12).fillColor(label === 'Result' ? resultColor(session) : COLORS.navy)
            .text(safeText(value), x + 12, y + 19, { width: boxW - 18, lineBreak: false, ellipsis: true });
    });

    const rowsUsed = Math.ceil(details.length / cols);
    const afterGrid = 334 + rowsUsed * (boxH + 8) + 4;
    center('Training aid only. Not a medical device. This certificate confirms practice session completion only and does not constitute CPR certification.',
        afterGrid, { font: 'Helvetica-Oblique', size: 8.5, color: COLORS.muted });

    const sigY = H - 78;
    const sigW = 200;
    doc.moveTo(90, sigY).lineTo(90 + sigW, sigY).lineWidth(0.8).strokeColor(COLORS.text).stroke();
    doc.moveTo(W - 90 - sigW, sigY).lineTo(W - 90, sigY).stroke();
    doc.font('Helvetica').fontSize(10).fillColor(COLORS.text)
        .text('Trainer signature', 90, sigY + 6, { width: sigW, align: 'center' })
        .text(`Date: ${formatDate(session.date_time, tz, true)}`, W - 90 - sigW, sigY + 6, { width: sigW, align: 'center' });

    doc.end();
}

/**
 * GET /api/export/all (admin only)
 * Every record as one JSON file: trainees, sign-in accounts (never password hashes), settings,
 * all sessions with their compression-by-compression details, quiz attempts, practice assignments,
 * survey responses, announcements and the activity log. Readable without L.I.F.E.; for a
 * file that can be restored, use Settings -> Download backup (.db).
 */
router.get('/all', adminOnly, (req, res) => {
    audit(req.user, 'export.full_data', 'Full data export (JSON)');
    const details = prepare('SELECT session_id, ts, bpm, elbow_angle, elbow_locked FROM session_details ORDER BY session_id, ts').all();
    const bySession = new Map();
    for (const { session_id: sessionId, ...detail } of details) {
        if (!bySession.has(sessionId)) bySession.set(sessionId, []);
        bySession.get(sessionId).push({ ...detail, elbow_locked: Boolean(detail.elbow_locked) });
    }
    const data = {
        app: 'L.I.F.E. – Localized Intelligent First-aid Evaluator',
        kind: 'full-data-export',
        version: 1,
        exported_at: new Date().toISOString(),
        trainees: prepare('SELECT * FROM trainees ORDER BY trainee_id').all(),
        sections: prepare('SELECT * FROM sections ORDER BY section_id').all(),
        accounts: prepare('SELECT user_id, username, role, trainee_id, is_active, created_at FROM users ORDER BY user_id').all(),
        settings: Object.fromEntries(prepare('SELECT key, value FROM settings ORDER BY key').all().map(row => [row.key, row.value])),
        sessions: prepare('SELECT * FROM sessions ORDER BY session_id').all().map(row => ({
            ...row,
            counts: safeJson(row.counts),
            procedure_steps: safeJson(row.procedure_steps),
            observation: safeJson(row.observation),
            session_type: sessionTypeLabel(safeJson(row.counts)).toLowerCase(),
            details: bySession.get(row.session_id) || [],
        })),
        quiz_attempts: prepare('SELECT * FROM quiz_attempts ORDER BY attempt_id').all().map(row => ({ ...row, answers: safeJson(row.answers) })),
        assignments: prepare('SELECT * FROM assignments ORDER BY assignment_id').all(),
        survey_responses: prepare('SELECT * FROM survey_responses ORDER BY response_id').all().map(row => ({ ...row, answers: safeJson(row.answers) })),
        announcements: prepare('SELECT * FROM announcements ORDER BY announcement_id').all(),
        activity_log: prepare('SELECT * FROM audit_log ORDER BY log_id').all(),
        quiz_questions: prepare('SELECT * FROM quiz_questions ORDER BY position, question_id').all().map(row => ({ ...row, choices: safeJson(row.choices) })),
        survey_items: prepare('SELECT * FROM survey_items ORDER BY position, code').all(),
        messages: prepare('SELECT * FROM messages ORDER BY message_id').all(),
    };
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', attachmentHeader(`life_full_data_${fileDate()}.json`));
    res.setHeader('Cache-Control', 'no-store');
    res.send(JSON.stringify(data, null, 2));
});

export default router;