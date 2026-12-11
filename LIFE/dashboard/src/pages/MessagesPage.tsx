/**
 * Messages: private one-to-one chat, with photos and files of any size attached.
 * Administrator <-> trainer <-> trainee (staff can message anyone; trainees message trainers and administrators).
 * New messages, "Seen", unsent and pinned messages arrive at once through the live connection
 * (utils/messageStream); if it is down, the page checks every 3 seconds instead.
 * Each message has a menu: Pin, Forward, Remove for you and (your own) Unsend; the header can delete
 * the whole conversation for you.
 *
 * Uploads are kept by the page (not by the open conversation), so switching to another person does
 * not stop a large file that is still being sent. Files are sent one after another.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ClipboardEvent, DragEvent, FormEvent, KeyboardEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ApiError, api, type ChatAttachment, type ChatContact, type ChatMessage } from '../api/client';
import { useAuth } from '../hooks/useAuth';
import { Banner, EmptyState, Modal, PageHeader, Spinner, initials } from '../components/ui';
import { ChatIcon, ChevronLeftIcon, DownloadIcon, EyeOffIcon, FileIcon, ForwardIcon, MoreIcon, PaperclipIcon, PinIcon, SendIcon, TrashIcon, UndoIcon } from '../components/icons';
import { MESSAGES_CHANGED_EVENT } from '../components/Sidebar';
import { errorMessage, formatBytes, formatDate, formatDateTime } from '../utils/format';
import { isMessageStreamConnected, subscribeToMessages, type MessageEvent } from '../utils/messageStream';
import './MessagesPage.css';

const ROLE_LABEL: Record<ChatContact['role'], string> = { admin: 'Administrator', trainer: 'Trainer', trainee: 'Trainee' };
/** People one message can be forwarded to at once (the server's limit too). */
const FORWARD_LIMIT = 20;
const MAX_LENGTH = 2000;

const notifyChanged = () => window.dispatchEvent(new Event(MESSAGES_CHANGED_EVENT));

function timeLabel(value: string): string {
  const date = new Date(value);
  const today = new Date();
  if (date.toDateString() === today.toDateString()) return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return formatDate(value);
}

/** Refresh at most this often while the live connection is open (it pushes every change anyway). */
const LIVE_SAFETY_REFRESH_MS = 30000;
/** Refresh this often when the live connection is down. */
const FALLBACK_REFRESH_MS = 3000;

function previewText(message: NonNullable<ChatContact['last_message']>): string {
  if (message.unsent) return message.from_me ? 'You unsent a message' : 'Unsent a message';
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

  const contactsLoadedAt = useRef(0);
  const loadContacts = useCallback(() => {
    contactsLoadedAt.current = Date.now();
    api.getChatContacts().then(data => setContacts(data.contacts)).catch(err => setError(errorMessage(err, 'Could not load your contacts')));
  }, []);
  // The last live event, handed to the open conversation so it reloads at once.
  const [liveEvent, setLiveEvent] = useState<{ event: MessageEvent; n: number } | null>(null);
  useEffect(() => {
    loadContacts();
    const unsubscribe = subscribeToMessages(event => {
      loadContacts();
      setLiveEvent(current => ({ event, n: (current?.n ?? 0) + 1 }));
    });
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      const wait = isMessageStreamConnected() ? LIVE_SAFETY_REFRESH_MS : FALLBACK_REFRESH_MS * 3;
      if (Date.now() - contactsLoadedAt.current >= wait) loadContacts();
    }, FALLBACK_REFRESH_MS);
    return () => { unsubscribe(); window.clearInterval(timer); };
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
              contacts={contacts ?? []}
              liveEvent={liveEvent}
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
  contacts: ChatContact[];
  liveEvent: { event: MessageEvent; n: number } | null;
  onBack: () => void;
  onChanged: () => void;
  uploads: Upload[];
  sentCount: number;
  onFiles: (files: File[]) => void;
  onCancel: (id: number) => void;
  onRetry: (id: number) => void;
}

function Conversation({ contact, contacts, liveEvent, onBack, onChanged, uploads, sentCount, onFiles, onCancel, onRetry }: ConversationProps) {
  const [messages, setMessages] = useState<ChatMessage[] | null>(null);
  const [pinned, setPinned] = useState<ChatMessage[]>([]);
  const [showPins, setShowPins] = useState(false);
  const [menuFor, setMenuFor] = useState<number | null>(null);
  const [menuPos, setMenuPos] = useState<{ left: number; top?: number; bottom?: number }>({ left: 0 });
  const listRef = useRef<HTMLDivElement>(null);
  const [forwarding, setForwarding] = useState<ChatMessage | null>(null);
  const [highlight, setHighlight] = useState<number | null>(null);
  const loadedAt = useRef(0);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [dragging, setDragging] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const lastIdRef = useRef<number | null>(null);
  const dragDepth = useRef(0);

  const load = useCallback(async () => {
    loadedAt.current = Date.now();
    try {
      const data = await api.getConversation(contact.user_id);
      setMessages(data.messages);
      setPinned(data.pinned ?? []);
      if (contact.unread > 0) { notifyChanged(); onChanged(); }
    } catch (err) {
      setError(errorMessage(err, 'Could not load the conversation'));
    }
  }, [contact.user_id, contact.unread, onChanged]);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      const wait = isMessageStreamConnected() ? LIVE_SAFETY_REFRESH_MS : FALLBACK_REFRESH_MS;
      if (Date.now() - loadedAt.current >= wait) void load();
    }, 1000);
    return () => window.clearInterval(timer);
  }, [load]);

  // A live event about this conversation (or a catch-up after reconnecting): reload now.
  const liveN = liveEvent?.n ?? 0;
  const liveWith = liveEvent?.event.with;
  useEffect(() => {
    if (liveN && (liveWith === undefined || liveWith === contact.user_id)) void load();
  }, [liveN, liveWith, contact.user_id, load]);

  // Close the message menu on any click elsewhere or Escape.
  useEffect(() => {
    if (menuFor === null) return undefined;
    const close = () => setMenuFor(null);
    const onKey = (event: globalThis.KeyboardEvent) => { if (event.key === 'Escape') close(); };
    const list = listRef.current;
    window.addEventListener('click', close);
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', close);
    list?.addEventListener('scroll', close, { passive: true });
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', close);
      list?.removeEventListener('scroll', close);
    };
  }, [menuFor]);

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

  const act = async (work: () => Promise<unknown>, failure: string) => {
    setMenuFor(null);
    setError('');
    try {
      await work();
      await load();
      notifyChanged();
      onChanged();
    } catch (err) {
      setError(errorMessage(err, failure));
    }
  };
  const unsend = (message: ChatMessage) => {
    if (!window.confirm(`Unsend this ${message.attachment ? 'file' : 'message'} for everyone? ${contact.name} will see "unsent a message".`)) return;
    void act(() => api.unsendMessage(message.message_id), 'The message could not be unsent');
  };
  const removeForMe = (message: ChatMessage) => {
    if (!window.confirm(`Remove this message for you? ${contact.name} will still see it.`)) return;
    void act(() => api.removeMessage(message.message_id), 'The message could not be removed');
  };
  const togglePin = (message: ChatMessage) => void act(() => api.pinMessage(message.message_id, !message.pinned), 'The message could not be pinned');
  const deleteConversation = () => {
    if (!window.confirm(`Delete this conversation for you? ${contact.name} will still have it. New messages will show again.`)) return;
    void act(() => api.deleteConversation(contact.user_id), 'The conversation could not be deleted');
  };
  const jumpTo = (id: number) => {
    const element = document.getElementById(`chat-msg-${id}`);
    if (!element) { setError('That message is older than the 300 shown here.'); return; }
    element.scrollIntoView({ block: 'center', behavior: 'smooth' });
    setHighlight(id);
    window.setTimeout(() => setHighlight(current => (current === id ? null : current)), 2000);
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
        <button type="button" className="btn btn-ghost btn-icon chat-header-action" onClick={deleteConversation} aria-label="Delete conversation" title="Delete this conversation for you">
          <TrashIcon size={17} />
        </button>
      </header>
      {pinned.length > 0 && (
        <div className={`chat-pins ${showPins ? 'open' : ''}`}>
          <button type="button" className="chat-pins-toggle" onClick={() => setShowPins(open => !open)} aria-expanded={showPins}>
            <PinIcon size={15} />
            <span className="chat-pins-text"><b>{pinned.length === 1 ? 'Pinned' : `${pinned.length} pinned`}</b> {messageSummary(pinned[0])}</span>
            <span className="chat-pins-more">{showPins ? 'Hide' : pinned.length > 1 ? 'Show all' : 'Show'}</span>
          </button>
          {showPins && (
            <ul className="chat-pins-list">
              {pinned.map(message => (
                <li key={message.message_id}>
                  <button type="button" className="chat-pin-jump" onClick={() => jumpTo(message.message_id)}>
                    <span className="chat-pin-who">{message.from_me ? 'You' : contact.name}</span> {messageSummary(message)}
                  </button>
                  <button type="button" className="chat-pin-unpin" onClick={() => togglePin(message)}>Unpin</button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      <Banner kind="error" onDismiss={() => setError('')}>{error}</Banner>
      <Banner kind="success" onDismiss={() => setNotice('')}>{notice}</Banner>
      <div className="chat-messages" aria-live="polite" ref={listRef}>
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
              <div id={`chat-msg-${message.message_id}`} className={`chat-bubble-row ${message.from_me ? 'mine' : 'theirs'} ${highlight === message.message_id ? 'highlight' : ''}`}>
                {message.unsent ? (
                  <div className="chat-bubble unsent" title={formatDateTime(message.created_at)}>
                    <p>{message.from_me ? 'You unsent a message' : `${contact.name} unsent a message`}</p>
                  </div>
                ) : (
                  <div className={`chat-bubble ${message.attachment ? 'has-file' : ''}`} title={formatDateTime(message.created_at)}>
                    {message.forwarded && <span className="chat-forwarded"><ForwardIcon size={12} /> Forwarded</span>}
                    {message.attachment && <Attachment file={message.attachment} />}
                    {message.body && <p>{message.body}</p>}
                    <span className="chat-bubble-meta">
                      {message.pinned && <><PinIcon size={10} /> Pinned · </>}
                      {new Date(message.created_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
                      {message.from_me && <> · {message.read_at ? 'Seen' : 'Sent'}</>}
                    </span>
                  </div>
                )}
                <div className="chat-menu-wrap">
                  <button
                    type="button"
                    className="btn btn-ghost btn-icon chat-more"
                    aria-label="Message options"
                    aria-haspopup="menu"
                    aria-expanded={menuFor === message.message_id}
                    onClick={event => {
                      event.stopPropagation();
                      // Placed on screen next to the button, kept inside the window; opens upwards
                      // when there is not enough room below inside the conversation.
                      const list = listRef.current?.getBoundingClientRect();
                      const button = event.currentTarget.getBoundingClientRect();
                      const width = 214;
                      const left = Math.min(Math.max(8, message.from_me ? button.right - width : button.left), window.innerWidth - width - 8);
                      const up = Boolean(list && list.bottom - button.bottom < 190);
                      setMenuPos(up ? { left, bottom: window.innerHeight - button.top + 2 } : { left, top: button.bottom + 2 });
                      setMenuFor(current => (current === message.message_id ? null : message.message_id));
                    }}
                  >
                    <MoreIcon size={16} />
                  </button>
                  {menuFor === message.message_id && (
                    <div className="chat-menu" style={menuPos} role="menu" onClick={event => event.stopPropagation()}>
                      {!message.unsent && (
                        <>
                          <button type="button" role="menuitem" onClick={() => togglePin(message)}><PinIcon size={15} /> {message.pinned ? 'Unpin' : 'Pin'}</button>
                          <button type="button" role="menuitem" onClick={() => { setMenuFor(null); setForwarding(message); }}><ForwardIcon size={15} /> Forward</button>
                        </>
                      )}
                      <button type="button" role="menuitem" onClick={() => removeForMe(message)}><EyeOffIcon size={15} /> Remove for you</button>
                      {message.from_me && !message.unsent && (
                        <button type="button" role="menuitem" className="danger" onClick={() => unsend(message)}><UndoIcon size={15} /> Unsend for everyone</button>
                      )}
                    </div>
                  )}
                </div>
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
      {forwarding && (
        <ForwardDialog
          message={forwarding}
          contacts={contacts}
          onClose={() => setForwarding(null)}
          onSent={count => {
            setForwarding(null);
            notifyChanged();
            onChanged();
            setNotice(`Forwarded to ${count} ${count === 1 ? 'person' : 'people'}.`);
          }}
        />
      )}
    </div>
  );
}

/** One line describing a message (pinned bar, forward dialog). */
function messageSummary(message: ChatMessage): string {
  if (message.attachment) return `${message.attachment.image ? 'Photo' : 'File'}: ${message.attachment.name}${message.body ? ` · ${message.body}` : ''}`;
  return message.body.length > 120 ? `${message.body.slice(0, 120)}...` : message.body;
}

function ForwardDialog({ message, contacts, onClose, onSent }: { message: ChatMessage; contacts: ChatContact[]; onClose: () => void; onSent: (count: number) => void }) {
  const [chosen, setChosen] = useState<Set<number>>(new Set());
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const term = search.trim().toLowerCase();
  const shown = contacts.filter(c => !term || `${c.name} ${c.username} ${c.section ?? ''} ${c.organization ?? ''}`.toLowerCase().includes(term));
  const toggle = (id: number) => setChosen(current => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id);
    else if (next.size < FORWARD_LIMIT) next.add(id);
    return next;
  });
  // "Select all" picks everyone shown (after the search), up to the limit of one forward.
  const allShownChosen = shown.length > 0 && shown.slice(0, FORWARD_LIMIT).every(c => chosen.has(c.user_id))
    && (shown.length <= FORWARD_LIMIT || chosen.size >= FORWARD_LIMIT);
  const toggleAllShown = () => setChosen(current => {
    if (allShownChosen) {
      const next = new Set(current);
      shown.forEach(c => next.delete(c.user_id));
      return next;
    }
    const next = new Set(current);
    for (const c of shown) {
      if (next.size >= FORWARD_LIMIT) break;
      next.add(c.user_id);
    }
    return next;
  });
  const send = async () => {
    setBusy(true);
    setError('');
    try {
      const { forwarded } = await api.forwardMessage(message.message_id, [...chosen]);
      onSent(forwarded);
    } catch (err) {
      setError(errorMessage(err, 'The message was not forwarded'));
      setBusy(false);
    }
  };
  return (
    <Modal
      title="Forward"
      subtitle="Send a copy to other people. It is marked as forwarded."
      onClose={onClose}
      actions={(
        <>
          <button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button>
          <button type="button" className="btn btn-primary" disabled={!chosen.size || busy} onClick={() => void send()}>
            {busy ? <Spinner /> : <ForwardIcon size={16} />} Forward{chosen.size ? ` to ${chosen.size}` : ''}
          </button>
        </>
      )}
    >
      <Banner kind="error" onDismiss={() => setError('')}>{error}</Banner>
      <div className="forward-preview">{messageSummary(message)}</div>
      <input className="form-input" type="search" placeholder="Search people" value={search} onChange={event => setSearch(event.target.value)} aria-label="Search people" />
      {shown.length > 1 && (
        <label className="forward-all">
          <input
            type="checkbox"
            checked={allShownChosen}
            ref={box => { if (box) box.indeterminate = !allShownChosen && shown.some(c => chosen.has(c.user_id)); }}
            onChange={toggleAllShown}
          />
          <span>{allShownChosen ? 'Unselect all' : `Select all${shown.length > FORWARD_LIMIT ? ` (first ${FORWARD_LIMIT})` : ''}`}</span>
          <small>{chosen.size} of at most {FORWARD_LIMIT} chosen</small>
        </label>
      )}
      <ul className="forward-list">
        {shown.length === 0 && <li className="forward-empty">No one matches.</li>}
        {shown.map(contact => (
          <li key={contact.user_id}>
            <label className={`forward-person ${chosen.has(contact.user_id) ? 'chosen' : ''}`}>
              <input type="checkbox" checked={chosen.has(contact.user_id)} onChange={() => toggle(contact.user_id)} />
              <span className={`chat-avatar role-${contact.role}`} aria-hidden="true">{initials(contact.name)}</span>
              <span className="forward-name">{contact.name}<small>{ROLE_LABEL[contact.role]}{contact.section ? ` · ${contact.section}` : ''}</small></span>
            </label>
          </li>
        ))}
      </ul>
    </Modal>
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
  const onlineNote = file.online === 'saving'
    ? <span className="chat-online saving"><Spinner size={11} /> Saving an online copy...</span>
    : file.online === 'not_saved'
      ? <span className="chat-online warn">Not kept online (the online space for files is full). Download it to keep it.</span>
      : null;
  if (file.image && !broken) {
    return (
      <div className="chat-photo">
        <a href={file.url} target="_blank" rel="noopener noreferrer" title="Open the full photo">
          <img src={file.url} alt={file.name} loading="lazy" onError={() => setBroken(true)} />
        </a>
        <a className="chat-photo-save" href={downloadUrl} download={file.name}><DownloadIcon size={13} /> {file.name} · {formatBytes(file.size)}</a>
        {onlineNote}
      </div>
    );
  }
  return (
    <>
      <a className="chat-file" href={downloadUrl} download={file.name} title={`Download ${file.name}`}>
        <FileIcon size={22} />
        <span className="chat-file-text"><span className="chat-file-name">{file.name}</span><small>{formatBytes(file.size)} · Download</small></span>
        <DownloadIcon size={16} />
      </a>
      {onlineNote}
    </>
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
