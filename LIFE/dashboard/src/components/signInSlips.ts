/**
 * Sign-in slips and the sign-in list (CSV) for trainee accounts with a temporary password:
 * used after a CSV import and after creating accounts or resetting passwords for many trainees.
 */

import { downloadBlob } from '../api/client';

export interface SlipEntry {
  full_name: string;
  organization?: string | null;
  username: string;
  temporary_password: string;
}

const csvCell = (value: string) => (/[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);
const escapeHtml = (value: string) => value.replace(/[&<>"']/g, ch => `&#${ch.charCodeAt(0)};`);

export function signInAddress(): string {
  return `${window.location.origin}/login`;
}

export function downloadSignInList(entries: SlipEntry[], fileName = 'life_trainee_sign_in.csv'): void {
  const url = signInAddress();
  const lines = ['full_name,organization,username,temporary_password,sign_in_address',
    ...entries.map(e => [e.full_name, e.organization ?? '', e.username, e.temporary_password, url].map(csvCell).join(','))];
  downloadBlob(new Blob([`\uFEFF${lines.join('\n')}\n`], { type: 'text/csv;charset=utf-8' }), fileName);
}

/** Prints two slips per row through a hidden frame; returns the frame so the caller can remove it. */
export function printSignInSlips(entries: SlipEntry[], previous?: HTMLIFrameElement | null): HTMLIFrameElement {
  const url = signInAddress();
  const slips = entries.map(e => `<div class="slip"><h1>L.I.F.E. sign-in</h1><p>${escapeHtml(e.full_name)}${e.organization ? ` · ${escapeHtml(e.organization)}` : ''}</p>
<p>Address: ${escapeHtml(url)}</p><p>Username: <code>${escapeHtml(e.username)}</code></p>
<p>Temporary password: <code>${escapeHtml(e.temporary_password)}</code></p>
<small>Choose your own password at first sign-in. Keep this slip private.</small></div>`).join('');
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>L.I.F.E. sign-in slips</title><style>
body{font-family:Segoe UI,Arial,sans-serif;padding:16px;color:#0f2240;display:grid;grid-template-columns:1fr 1fr;gap:12px}
.slip{border:2px dashed #0a2e56;border-radius:8px;padding:12px 16px;break-inside:avoid}
h1{font-size:15px;margin:0 0 2px;color:#0a2e56}p{margin:4px 0;font-size:13px}code{font-size:15px;font-weight:700;letter-spacing:1px}
small{color:#5b6880;font-size:11px}</style></head><body>${slips}</body></html>`;
  previous?.remove();
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = 'position:fixed;width:0;height:0;border:0;visibility:hidden;';
  frame.onload = () => { frame.contentWindow?.focus(); frame.contentWindow?.print(); };
  frame.srcdoc = html;
  document.body.appendChild(frame);
  return frame;
}
