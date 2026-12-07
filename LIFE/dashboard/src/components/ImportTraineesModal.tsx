/**
 * Bulk import of trainees from a CSV file or pasted spreadsheet rows (admin).
 * Columns (header row, any order, case ignored): full_name (or name), organization, notes,
 * consent (Yes/No), section (the name of an existing section). Sign-in accounts can be created for everyone; their temporary passwords are
 * shown once, with a printable sheet of slips and a CSV download.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { api, downloadBlob, type Section } from '../api/client';
import type { ImportResult, ImportRow } from '../api/types';
import { errorMessage } from '../utils/format';
import { Banner, Modal, Spinner } from './ui';
import { DownloadIcon, PrintIcon, WarningIcon } from './icons';

const MAX_ROWS = 500;
const HEADERS: Record<keyof ImportRow, string[]> = {
  full_name: ['full_name', 'full name', 'name', 'trainee', 'trainee name', 'pangalan'],
  organization: ['organization', 'organisation', 'org', 'school', 'batch', 'group'],
  notes: ['notes', 'note', 'remarks'],
  consent_given: ['consent', 'consent_given', 'consent given'],
  section: ['section', 'class', 'seksyon'],
};

/** Minimal CSV parser (quotes, doubled quotes, commas/semicolons/tabs, CRLF). */
export function parseDelimited(text: string): string[][] {
  const firstLine = text.split(/\r?\n/, 1)[0] ?? '';
  const delimiter = firstLine.includes('\t') ? '\t' : (firstLine.split(';').length > firstLine.split(',').length ? ';' : ',');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i += 1; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delimiter) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      row.push(cell); cell = '';
      if (row.some(value => value.trim() !== '')) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some(value => value.trim() !== '')) rows.push(row);
  return rows;
}

/** Rows with recognised columns; without a recognisable header the first column is the name. */
export function toImportRows(table: string[][]): { rows: ImportRow[]; columns: string[] } {
  if (!table.length) return { rows: [], columns: [] };
  const header = table[0].map(value => value.replace(/^﻿/, '').trim().toLowerCase());
  const index = Object.fromEntries(
    (Object.keys(HEADERS) as (keyof ImportRow)[]).map(key => [key, header.findIndex(name => HEADERS[key].includes(name))]),
  ) as Record<keyof ImportRow, number>;
  const hasHeader = index.full_name >= 0;
  const body = hasHeader ? table.slice(1) : table;
  if (!hasHeader) index.full_name = 0;
  const value = (cells: string[], key: keyof ImportRow) => (index[key] >= 0 ? (cells[index[key]] ?? '').trim() : '');
  return {
    rows: body.map(cells => ({
      full_name: value(cells, 'full_name'),
      organization: value(cells, 'organization') || undefined,
      notes: value(cells, 'notes') || undefined,
      consent_given: value(cells, 'consent_given') || undefined,
      section: value(cells, 'section') || undefined,
    })),
    columns: (Object.keys(HEADERS) as (keyof ImportRow)[]).filter(key => index[key] >= 0),
  };
}

const TEMPLATE = 'full_name,organization,consent,notes\nJuan Dela Cruz,Nursing Batch 2026,Yes,\nAna Reyes,Nursing Batch 2026,Yes,Left-handed\n';
const csvCell = (value: string) => (/[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);

export function ImportTraineesModal({ onClose, onImported }: { onClose: () => void; onImported: () => void }) {
  const [text, setText] = useState('');
  const [fileName, setFileName] = useState('');
  const [createAccounts, setCreateAccounts] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<ImportResult | null>(null);
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const [sections, setSections] = useState<Section[]>([]);
  const [sectionId, setSectionId] = useState('');
  useEffect(() => { api.getSections().then(res => setSections(res.sections)).catch(() => undefined); }, []);

  const parsed = useMemo(() => toImportRows(parseDelimited(text)), [text]);
  const rows = parsed.rows.filter(row => row.full_name || row.organization || row.notes);
  const missingNames = rows.filter(row => !row.full_name).length;

  const readFile = async (file: File | undefined) => {
    if (!file) return;
    setFileName(file.name);
    setText(await file.text());
    setResult(null);
  };

  const runImport = async () => {
    setBusy(true);
    setError('');
    try {
      const res = await api.importTrainees(rows, createAccounts, sectionId ? Number(sectionId) : null);
      setResult(res);
      if (res.created.length) onImported();
    } catch (err) {
      setError(errorMessage(err, 'Import failed'));
    } finally {
      setBusy(false);
    }
  };

  const accounts = result?.created.filter(item => item.account) ?? [];
  const signInUrl = `${window.location.origin}/login`;

  const downloadCredentials = () => {
    const lines = ['full_name,organization,username,temporary_password,sign_in_address',
      ...accounts.map(item => [item.trainee.full_name, item.trainee.organization ?? '', item.account!.username, item.account!.temporary_password, signInUrl].map(csvCell).join(','))];
    downloadBlob(new Blob([`﻿${lines.join('\n')}\n`], { type: 'text/csv;charset=utf-8' }), 'life_trainee_sign_in.csv');
  };

  const printSlips = () => {
    const escape = (value: string) => value.replace(/[&<>"']/g, ch => `&#${ch.charCodeAt(0)};`);
    const slips = accounts.map(item => `<div class="slip"><h1>L.I.F.E. sign-in</h1><p>${escape(item.trainee.full_name)}${item.trainee.organization ? ` · ${escape(item.trainee.organization)}` : ''}</p>
<p>Address: ${escape(signInUrl)}</p><p>Username: <code>${escape(item.account!.username)}</code></p>
<p>Temporary password: <code>${escape(item.account!.temporary_password)}</code></p>
<small>Choose your own password at first sign-in. Keep this slip private.</small></div>`).join('');
    const html = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>L.I.F.E. sign-in slips</title><style>
body{font-family:Segoe UI,Arial,sans-serif;padding:16px;color:#0f2240;display:grid;grid-template-columns:1fr 1fr;gap:12px}
.slip{border:2px dashed #0a2e56;border-radius:8px;padding:12px 16px;break-inside:avoid}
h1{font-size:15px;margin:0 0 2px;color:#0a2e56}p{margin:4px 0;font-size:13px}code{font-size:15px;font-weight:700;letter-spacing:1px}
small{color:#5b6880;font-size:11px}</style></head><body>${slips}</body></html>`;
    frameRef.current?.remove();
    const frame = document.createElement('iframe');
    frame.setAttribute('aria-hidden', 'true');
    frame.style.cssText = 'position:fixed;width:0;height:0;border:0;visibility:hidden;';
    frame.onload = () => { frame.contentWindow?.focus(); frame.contentWindow?.print(); };
    frame.srcdoc = html;
    document.body.appendChild(frame);
    frameRef.current = frame;
  };

  const close = () => { frameRef.current?.remove(); onClose(); };

  return (
    <Modal
      title="Import trainees"
      subtitle="Add a class list from a spreadsheet"
      size="lg"
      closeOnBackdrop={false}
      onClose={close}
      actions={result ? (
        <>
          {accounts.length > 0 && <button type="button" className="btn btn-secondary" onClick={printSlips}><PrintIcon /> Print slips</button>}
          {accounts.length > 0 && <button type="button" className="btn btn-secondary" onClick={downloadCredentials}><DownloadIcon /> Download sign-in list (CSV)</button>}
          <button type="button" className="btn btn-primary" onClick={close}>Done</button>
        </>
      ) : (
        <>
          <button type="button" className="btn btn-secondary" onClick={close}>Cancel</button>
          <button type="button" className="btn btn-primary" onClick={() => void runImport()} disabled={busy || rows.length === 0 || rows.length > MAX_ROWS}>
            {busy ? <><Spinner /> Importing...</> : `Import ${rows.length || ''} trainee${rows.length === 1 ? '' : 's'}`}
          </button>
        </>
      )}
    >
      <Banner kind="error" onDismiss={() => setError('')}>{error}</Banner>

      {!result && (
        <>
          <p className="form-help" style={{ marginBottom: 12 }}>
            Use a CSV file saved from Excel or Google Sheets, or paste the rows below. Columns: <code>full_name</code> (required),{' '}
            <code>organization</code>, <code>consent</code> (Yes/No), <code>notes</code>, <code>section</code> (the name of a section you already made). Rows that match an existing trainee (same name and organization) are skipped.{' '}
            <button type="button" className="btn-link" onClick={() => downloadBlob(new Blob([TEMPLATE], { type: 'text/csv' }), 'life_trainee_import_template.csv')}>Download a template</button>
          </p>
          <div className="form-group">
            <label className="form-label" htmlFor="import-file">CSV file</label>
            <input id="import-file" type="file" accept=".csv,.txt,text/csv" className="form-input" onChange={event => void readFile(event.target.files?.[0])} />
            {fileName && <small className="form-help">{fileName}</small>}
          </div>
          <div className="form-group">
            <label className="form-label" htmlFor="import-text">…or paste rows</label>
            <textarea id="import-text" className="form-input" rows={5} value={text} onChange={event => { setText(event.target.value); setResult(null); }} placeholder={TEMPLATE} />
          </div>
          {sections.length > 0 && (
            <div className="form-group">
              <label className="form-label" htmlFor="import-section">Put everyone in section</label>
              <select id="import-section" className="form-select" value={sectionId} onChange={event => setSectionId(event.target.value)}>
                <option value="">No section (or use the section column)</option>
                {sections.map(s => <option key={s.section_id} value={s.section_id}>{s.name}{s.trainer_username ? ` (trainer: ${s.trainer_username})` : ''}</option>)}
              </select>
              <small className="form-help">A row's <code>section</code> column, when filled in, takes the place of this choice.</small>
            </div>
          )}
          <label className="form-checkbox" style={{ marginBottom: 12 }}>
            <input type="checkbox" checked={createAccounts} onChange={event => setCreateAccounts(event.target.checked)} />
            <span>Create a sign-in account for each trainee (temporary passwords are shown once)</span>
          </label>

          {rows.length > 0 && (
            <>
              <p className="form-help">
                {rows.length} row{rows.length === 1 ? '' : 's'} found · columns recognised: {parsed.columns.join(', ') || 'first column as name'}
                {missingNames > 0 && <> · <strong className="text-danger">{missingNames} without a name (will be skipped)</strong></>}
                {rows.length > MAX_ROWS && <> · <strong className="text-danger">at most {MAX_ROWS} at once</strong></>}
              </p>
              <div className="table-container" style={{ maxHeight: 240, overflow: 'auto' }}>
                <table className="table">
                  <thead><tr><th>#</th><th>Name</th><th>Organization</th>{parsed.columns.includes('section') && <th>Section</th>}<th>Consent</th><th>Notes</th></tr></thead>
                  <tbody>
                    {rows.slice(0, 50).map((row, i) => (
                      <tr key={i}>
                        <td className="text-muted">{i + 1}</td>
                        <td>{row.full_name || <span className="text-danger">missing</span>}</td>
                        <td>{row.organization || '—'}</td>
                        {parsed.columns.includes('section') && <td>{row.section || '—'}</td>}
                        <td>{/^(yes|y|true|1|given|oo)$/i.test(String(row.consent_given ?? '')) ? 'Yes' : 'No'}</td>
                        <td>{row.notes || ''}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {rows.length > 50 && <p className="form-help">Showing the first 50 rows.</p>}
            </>
          )}
        </>
      )}

      {result && (
        <>
          <Banner kind={result.created.length ? 'success' : 'warning'}>
            {result.created.length} trainee{result.created.length === 1 ? '' : 's'} added{result.skipped.length ? `, ${result.skipped.length} row${result.skipped.length === 1 ? '' : 's'} skipped` : ''}.
          </Banner>
          {accounts.length > 0 && (
            <>
              <p className="credentials-note" style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
                <WarningIcon size={16} />
                <span>Print the slips or download the sign-in list <strong>now</strong>: temporary passwords are shown only once.</span>
              </p>
              <div className="table-container" style={{ maxHeight: 260, overflow: 'auto' }}>
                <table className="table">
                  <thead><tr><th>Trainee</th><th>Username</th><th>Temporary password</th></tr></thead>
                  <tbody>
                    {accounts.map(item => (
                      <tr key={item.trainee.trainee_id}>
                        <td>{item.trainee.full_name}</td>
                        <td><code>{item.account!.username}</code></td>
                        <td><code>{item.account!.temporary_password}</code></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
          {result.skipped.length > 0 && (
            <>
              <h3 style={{ fontSize: 14, margin: '16px 0 6px' }}>Skipped rows</h3>
              <ul className="form-help">
                {result.skipped.map(item => <li key={item.row}>Row {item.row}{item.name ? ` (${item.name})` : ''}: {item.reason}</li>)}
              </ul>
            </>
          )}
        </>
      )}
    </Modal>
  );
}
