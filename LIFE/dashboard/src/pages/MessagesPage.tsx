/**
 * Messages: private one-to-one chat, with photos and files of any size attached.
 * Administrator <-> trainer <-> trainee (staff can message anyone; trainees message trainers and administrators).
 * The open conversation refreshes every 4 seconds and the contact list every 10 seconds.
 *
 * Uploads are kept by the page (not by the open conversation), so switching to another person does
 * not stop a large file that is still being sent. Files are sent one after another.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ClipboardEvent, DragEvent, FormEvent, KeyboardEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ApiError, api, type ChatAttachment, type ChatContact, type ChatMessage } from '../api/client';
import { useAuth } from '../hooks/useAuth';
import { Banner, EmptyState, PageHeader, Spinner, initials } from '../components/ui';
import { ChatIcon, ChevronLeftIcon, DownloadIcon, FileIcon, PaperclipIcon, SendIcon, TrashIcon } from '../components/icons';
import { MESSAGES_CHANGED_EVENT } from '../components/Sidebar';
import { errorMessage, formatBytes, formatDate, formatDateTime } from '../utils/format';
import './MessagesPage.css';

const ROLE_LABEL: Record<ChatContact['role'], string> = { admin: 'Administrator', trainer: 'Trainer', trainee: 'Trainee' };
const MAX_LENGTH = 2000;

const notifyChanged = () => window.dispatchEvent(new Event(MESSAGES_CHANGED_EVENT));

function timeLabel(value: string): string {
  const date = new Date(value);
  const today = new Date();
  if (date.toDateString() === today.toDateString()) return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return formatDate(value);
}

function previewText(message: NonNullable<ChatContact['last_message']>): string {
  const text = message.attachment ? `${message.attachment.image ? 'Photo' : 'File'}: ${message.attachment.name}` : message.body;
  return `${message.from_me ? 'You: ' : ''}${text}`;
}

/** A file waiting to be sent, being sent, or that failed. */
interface Upload {
  id: number;
  contactId: number;
  file: File;
  loaded: number;
  status: 'queued' | 'checking' | 'uploading' | 'failed';
  error?: string;
}

export default function MessagesPage() {
  const { isTrainee } = useAuth();
  const [params, setParams] = useSearchParams();
  const selectedId = Number(params.get('to')) || null;
  const [contacts, setContacts] = useState<ChatContact[] | null>(null);
  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState<'all' | ChatContact['role']>('all');
  const [error, setError] = useState('');

  const loadContacts = useCallback(() => {
    api.getChatContacts().then(data => setContacts(data.contacts)).catch(err => setError(errorMessage(err, 'Could not load your contacts')));
  }, []);
  useEffect(() => {
    loadContacts();
    const timer = window.setInterval(() => { if (document.visibilityState !== 'hidden') loadContacts(); }, 10000);
    return () => window.clearInterval(timer);
  }, [loadContacts]);

  // ---- uploads (one at a time, in the order they were added)
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [sentCount, setSentCount] = useState(0);
  const uploadsRef = useRef<Upload[]>([]);
  const cancelRef = useRef<{ id: number; cancel: () => void } | null>(null);
  const nextId = useRef(1);
  const busy = useRef(false);
  const update = useCallback((next: (list: Upload[]) => Upload[]) => {
    uploadsRef.current = next(uploadsRef.current);
    setUploads(uploadsRef.current);
  }, []);
  const patch = useCallback((id: number, change: Partial<Upload>) => update(list => list.map(u => (u.id === id ? { ...u, ...change } : u))), [update]);

  const pump = useCallback(async () => {
    if (busy.current) return;
    const upload = uploadsRef.current.find(u => u.status === 'queued');
    if (!upload) return;
    busy.current = true;
    try {
      patch(upload.id, { status: 'checking', error: undefined, loaded: 0 });
      await api.checkMessageFile(upload.contactId, upload.file);
      if (!uploadsRef.current.some(u => u.id === upload.id)) return; // cancelled while checking
      patch(upload.id, { status: 'uploading' });
      let lastPaint = 0;
      const { done, cancel } = api.uploadMessageFile(upload.contactId, upload.file, loaded => {
        const now = Date.now();
        if (now - lastPaint > 200 || loaded >= upload.file.size) { lastPaint = now; patch(upload.id, { loaded }); }
      });
      cancelRef.current = { id: upload.id, cancel };
      await done;
      update(list => list.filter(u => u.id !== upload.id));
      setSentCount(n => n + 1);
      notifyChanged();
      loadContacts();
    } catch (err) {
      if (err instanceof ApiError && err.code === 'CANCELLED') update(list => list.filter(u => u.id !== upload.id));
      else if (uploadsRef.current.some(u => u.id === upload.id)) patch(upload.id, { status: 'failed', error: errorMessage(err, 'The file was not sent') });
    } finally {
      cancelRef.current = null;
      busy.current = false;
      void pump();
    }
  }, [loadContacts, patch, update]);

  const addFiles = useCallback((contactId: number, files: File[]) => {
    if (!files.length) return;
    update(list => [...list, ...files.map(file => ({ id: nextId.current++, contactId, file, loaded: 0, status: 'queued' as const }))]);
    void pump();
  }, [pump, update]);
  const cancelUpload = useCallback((id: number) => {
    if (cancelRef.current?.id === id) cancelRef.current.cancel();
    else update(list => list.filter(u => u.id !== id));
  }, [update]);
  const retryUpload = useCallback((id: number) => { patch(id, { status: 'queued', error: undefined, loaded: 0 }); void pump(); }, [patch, pump]);

  // Warn before closing the tab while files are still being sent; stop them if the page is left.
  const sending = uploads.some(u => u.status !== 'failed');
  useEffect(() => {
    if (!sending) return undefined;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [sending]);
  useEffect(() => () => { cancelRef.current?.cancel(); }, []);

  const shown = useMemo(() => {
    const term = search.trim().toLowerCase();
    return (contacts ?? []).filter(contact =>
      (roleFilter === 'all' || contact.role === roleFilter)
      && (!term || `${contact.name} ${contact.username} ${contact.organization ?? ''} ${contact.section ?? ''}`.toLowerCase().includes(term)));
  }, [contacts, search, roleFilter]);
  const selected = contacts?.find(contact => contact.user_id === selectedId) ?? null;
  const select = (id: number | null) => setParams(id ? { to: String(id) } : {}, { replace: true });

  return (
    <div className="page messages-page">
      <PageHeader
        title="Messages"
        subtitle={isTrainee
          ? 'Ask your trainer or the administrator a question, and send photos or files. Only you and the person you write to can see them.'
          : 'Chat with trainers, administrators and trainees, and send photos or files. Only the two people in a conversation can see it.'}
      />
      <Banner kind="error" onDismiss={() => setError('')}>{error}</Banner>

      <div className={`card chat-shell ${selected ? 'has-selection' : ''}`}>
        <aside className="chat-contacts" aria-label="Contacts">
          <div className="chat-contacts-tools">
            <input className="form-input" type="search" placeholder="Search people" value={search} onChange={event => setSearch(event.target.value)} aria-label="Search people" />
            {!isTrainee && (
              <div className="segmented chat-roles" role="group" aria-label="Show">
                {(['all', 'admin', 'trainer', 'trainee'] as const).map(role => (
                  <button key={role} type="button" aria-pressed={roleFilter === role} onClick={() => setRoleFilter(role)}>
                    {role === 'all' ? 'All' : role === 'admin' ? 'Admins' : role === 'trainer' ? 'Trainers' : 'Trainees'}
                  </button>
                ))}
              </div>
            )}
          </div>
          {!contacts ? (
            <div className="page-loading"><Spinner /> Loading...</div>
          ) : shown.length === 0 ? (
            <p className="chat-empty-list">{contacts.length === 0
              ? (isTrainee ? 'No trainer or administrator account yet.' : 'No other accounts yet. Create trainer accounts in Settings & Backup, or give trainees an account.')
              : 'No one matches.'}</p>
          ) : (
            <ul className="chat-contact-list">
              {shown.map(contact => {
                const pending = uploads.filter(u => u.contactId === contact.user_id && u.status !== 'failed').length;
                return (
                  <li key={contact.user_id}>
                    <button type="button" className={`chat-contact ${contact.user_id === selectedId ? 'active' : ''}`} onClick={() => select(contact.user_id)}>
                      <span className={`chat-avatar role-${contact.role}`} aria-hidden="true">{initials(contact.name)}</span>
                      <span className="chat-contact-main">
                        <span className="chat-contact-top">
                          <span className="chat-contact-name">{contact.name}</span>
                          {contact.last_message && <span className="chat-contact-time">{timeLabel(contact.last_message.created_at)}</span>}
                        </span>
                        <span className="chat-contact-bottom">
                          <span className="chat-contact-preview">
                            {pending > 0
                              ? `Sending ${pending} file${pending === 1 ? '' : 's'}...`
                              : contact.last_message
                                ? previewText(contact.last_message)
                                : `${ROLE_LABEL[contact.role]}${contact.section ? ` · ${contact.section}` : contact.organization ? ` · ${contact.organization}` : ''}`}
                          </span>
                          {contact.unread > 0 && <span className="chat-unread" aria-label={`${contact.unread} unread`}>{contact.unread}</span>}
                        </span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </aside>

        <section className="chat-main" aria-label="Conversation">
          {selected ? (
            <Conversation
              key={selected.user_id}
              contact={selected}
              onBack={() => select(null)}
              onChanged={loadContacts}
              uploads={uploads.filter(u => u.contactId === selected.user_id)}
              sentCount={sentCount}
              onFiles={files => addFiles(selected.user_id, files)}
              onCancel={cancelUpload}
              onRetry={retryUpload}
            />
          ) : (
            <div className="chat-placeholder">
              <EmptyState icon={<ChatIcon size={28} />} title="Choose someone to message">
                {isTrainee ? 'Pick your trainer or the administrator on the left.' : 'Pick a person on the left to open the conversation.'}
              </EmptyState>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

interface ConversationProps {
  contact: ChatContact;
  onBack: () => void;
  onChanged: () => void;
  uploads: Upload[];
  sentCount: number;
  onFiles: (files: File[]) => void;
  onCancel: (id: number) => void;
  onRetry: (id: number) => void;
}

function Conversation({ contact, onBack, onChanged, uploads, sentCount, onFiles, onCancel, onRetry }: ConversationProps) {
  const [messages, setMessages] = useState<ChatMessage[] | null>(null);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [dragging, setDragging] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const lastIdRef = useRef<number | null>(null);
  const dragDepth = useRef(0);

  const load = useCallback(async () => {
    try {
      const data = await api.getConversation(contact.user_id);
      setMessages(data.messages);
      if (contact.unread > 0) { notifyChanged(); onChanged(); }
    } catch (err) {
      setError(errorMessage(err, 'Could not load the conversation'));
    }
  }, [contact.user_id, contact.unread, onChanged]);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => { if (document.visibilityState !== 'hidden') void load(); }, 4000);
    return () => window.clearInterval(timer);
  }, [load]);

  // A file finished sending: show it right away instead of at the next refresh.
  useEffect(() => { if (sentCount > 0) void load(); }, [sentCount, load]);

  // Scroll to the newest message when one arrives, or when a file starts sending.
  const uploadCount = uploads.length;
  useEffect(() => {
    const last = messages?.[messages.length - 1]?.message_id ?? null;
    if (last !== lastIdRef.current) {
      lastIdRef.current = last;
      endRef.current?.scrollIntoView({ block: 'end' });
    }
  }, [messages]);
  useEffect(() => { if (uploadCount) endRef.current?.scrollIntoView({ block: 'end' }); }, [uploadCount]);

  const send = async (event?: FormEvent) => {
    event?.preventDefault();
    const body = draft.trim();
    if (!body || sending) return;
    setSending(true);
    setError('');
    try {
      const { message } = await api.sendMessage(contact.user_id, body);
      setMessages(current => [...(current ?? []), message]);
      setDraft('');
      notifyChanged();
      onChanged();
    } catch (err) {
      setError(errorMessage(err, 'The message was not sent'));
    } finally {
      setSending(false);
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void send();
    }
  };

  // Photos pasted into the message box are sent as files.
  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = Array.from(event.clipboardData.files);
    if (files.length) {
      event.preventDefault();
      onFiles(files);
    }
  };

  const hasFiles = (event: DragEvent) => Array.from(event.dataTransfer.types).includes('Files');
  const onDragEnter = (event: DragEvent) => { if (!hasFiles(event)) return; event.preventDefault(); dragDepth.current += 1; setDragging(true); };
  const onDragLeave = () => { dragDepth.current = Math.max(0, dragDepth.current - 1); if (!dragDepth.current) setDragging(false); };
  const onDragOver = (event: DragEvent) => { if (hasFiles(event)) event.preventDefault(); };
  const onDrop = (event: DragEvent) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    dragDepth.current = 0;
    setDragging(false);
    onFiles(Array.from(event.dataTransfer.files));
  };

  const remove = async (message: ChatMessage) => {
    if (!window.confirm(message.attachment ? 'Delete this file for both of you?' : 'Delete this message for both of you?')) return;
    try {
      await api.deleteMessage(message.message_id);
      setMessages(current => (current ?? []).filter(m => m.message_id !== message.message_id));
      onChanged();
    } catch (err) {
      setError(errorMessage(err, 'The message could not be deleted'));
    }
  };

  let lastDay = '';
  return (
    <div className="chat-conversation" onDragEnter={onDragEnter} onDragLeave={onDragLeave} onDragOver={onDragOver} onDrop={onDrop}>
      {dragging && <div className="chat-drop" aria-hidden="true"><PaperclipIcon size={28} /><span>Drop files to send them to {contact.name}</span></div>}
      <header className="chat-header">
        <button type="button" className="btn btn-ghost btn-icon chat-back" onClick={onBack} aria-label="Back to contacts"><ChevronLeftIcon size={18} /></button>
        <span className={`chat-avatar role-${contact.role}`} aria-hidden="true">{initials(contact.name)}</span>
        <div>
          <div className="chat-header-name">{contact.name}</div>
          <div className="chat-header-meta">{ROLE_LABEL[contact.role]}{contact.section ? ` · ${contact.section}` : ''}{contact.organization ? ` · ${contact.organization}` : ''} · @{contact.username}</div>
        </div>
      </header>
      <Banner kind="error" onDismiss={() => setError('')}>{error}</Banner>
      <div className="chat-messages" aria-live="polite">
        {!messages ? (
          <div className="page-loading"><Spinner /> Loading...</div>
        ) : messages.length === 0 && uploads.length === 0 ? (
          <p className="chat-start">No messages yet. Say hello to {contact.name}.</p>
        ) : messages.map(message => {
          const day = new Date(message.created_at).toDateString();
          const showDay = day !== lastDay;
          lastDay = day;
          return (
            <div key={message.message_id}>
              {showDay && <div className="chat-day"><span>{formatDate(message.created_at)}</span></div>}
              <div className={`chat-bubble-row ${message.from_me ? 'mine' : 'theirs'}`}>
                <div className={`chat-bubble ${message.attachment ? 'has-file' : ''}`} title={formatDateTime(message.created_at)}>
                  {message.attachment && <Attachment file={message.attachment} />}
                  {message.body && <p>{message.body}</p>}
                  <span className="chat-bubble-meta">
                    {new Date(message.created_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
                    {message.from_me && <> · {message.read_at ? 'Seen' : 'Sent'}</>}
                  </span>
                </div>
                {message.from_me && (
                  <button type="button" className="btn btn-ghost btn-icon chat-delete" aria-label={message.attachment ? 'Delete file' : 'Delete message'} onClick={() => void remove(message)}><TrashIcon size={14} /></button>
                )}
              </div>
            </div>
          );
        })}
        {uploads.map(upload => <UploadRow key={upload.id} upload={upload} onCancel={() => onCancel(upload.id)} onRetry={() => onRetry(upload.id)} />)}
        <div ref={endRef} />
      </div>
      <form className="chat-composer" onSubmit={event => void send(event)}>
        <input
          ref={fileRef}
          type="file"
          multiple
          hidden
          onChange={event => {
            onFiles(Array.from(event.target.files ?? []));
            event.target.value = '';
          }}
        />
        <button type="button" className="btn btn-secondary btn-icon chat-attach" onClick={() => fileRef.current?.click()} aria-label="Attach photos or files" title="Attach photos or files (any size)">
          <PaperclipIcon size={18} />
        </button>
        <textarea
          className="form-input"
          rows={2}
          maxLength={MAX_LENGTH}
          placeholder={`Message ${contact.name}`}
          aria-label={`Message ${contact.name}`}
          value={draft}
          onChange={event => setDraft(event.target.value)}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
        />
        <button type="submit" className="btn btn-primary" disabled={sending || !draft.trim()}>
          {sending ? <Spinner /> : <SendIcon size={16} />} Send
        </button>
      </form>
      <p className="chat-hint">
        Enter sends · Shift+Enter starts a new line · Attach photos or files of any size, or drag them here
        {draft.length > MAX_LENGTH - 200 ? ` · ${MAX_LENGTH - draft.length} characters left` : ''}
      </p>
    </div>
  );
}

function Attachment({ file }: { file: ChatAttachment }) {
  const [broken, setBroken] = useState(false);
  if (!file.available) {
    return (
      <div className="chat-file missing">
        <FileIcon size={22} />
        <span className="chat-file-text"><span className="chat-file-name">{file.name}</span><small>This file is no longer on the server</small></span>
      </div>
    );
  }
  const downloadUrl = `${file.url}&download=1`;
  if (file.image && !broken) {
    return (
      <div className="chat-photo">
        <a href={file.url} target="_blank" rel="noopener noreferrer" title="Open the full photo">
          <img src={file.url} alt={file.name} loading="lazy" onError={() => setBroken(true)} />
        </a>
        <a className="chat-photo-save" href={downloadUrl} download={file.name}><DownloadIcon size={13} /> {file.name} · {formatBytes(file.size)}</a>
      </div>
    );
  }
  return (
    <a className="chat-file" href={downloadUrl} download={file.name} title={`Download ${file.name}`}>
      <FileIcon size={22} />
      <span className="chat-file-text"><span className="chat-file-name">{file.name}</span><small>{formatBytes(file.size)} · Download</small></span>
      <DownloadIcon size={16} />
    </a>
  );
}

function UploadRow({ upload, onCancel, onRetry }: { upload: Upload; onCancel: () => void; onRetry: () => void }) {
  const total = upload.file.size;
  const pct = total ? Math.min(100, Math.floor((upload.loaded / total) * 100)) : 0;
  const failed = upload.status === 'failed';
  const status = failed
    ? upload.error
    : upload.status === 'queued' ? 'Waiting to send...'
      : upload.status === 'checking' ? 'Starting...'
        : upload.loaded >= total ? 'Saving on the server...'
          : `${pct}% · ${formatBytes(upload.loaded)} of ${formatBytes(total)}`;
  return (
    <div className="chat-bubble-row mine">
      <div className={`chat-bubble chat-upload ${failed ? 'failed' : ''}`}>
        <div className="chat-file">
          <FileIcon size={22} />
          <span className="chat-file-text"><span className="chat-file-name">{upload.file.name}</span><small>{formatBytes(total)}</small></span>
        </div>
        {!failed && <div className="chat-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={`Sending ${upload.file.name}`}><span style={{ width: `${pct}%` }} /></div>}
        <div className="chat-upload-meta">
          <span>{status}</span>
          <span className="chat-upload-actions">
            {failed && <button type="button" onClick={onRetry}>Try again</button>}
            <button type="button" onClick={onCancel}>{failed ? 'Dismiss' : 'Cancel'}</button>
          </span>
        </div>
      </div>
    </div>
  );
}
