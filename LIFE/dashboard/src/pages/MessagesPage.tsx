/**
 * Messages: private one-to-one chat.
 * Administrator <-> trainer <-> trainee (staff can message anyone; trainees message trainers and administrators).
 * The open conversation refreshes every 4 seconds and the contact list every 10 seconds.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent, KeyboardEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, type ChatContact, type ChatMessage } from '../api/client';
import { useAuth } from '../hooks/useAuth';
import { Banner, EmptyState, PageHeader, Spinner, initials } from '../components/ui';
import { ChatIcon, ChevronLeftIcon, SendIcon, TrashIcon } from '../components/icons';
import { MESSAGES_CHANGED_EVENT } from '../components/Sidebar';
import { errorMessage, formatDate, formatDateTime } from '../utils/format';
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
          ? 'Ask your trainer or the administrator a question. Only you and the person you write to can read the conversation.'
          : 'Chat with trainers, administrators and trainees. Only the two people in a conversation can read it.'}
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
              {shown.map(contact => (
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
                          {contact.last_message
                            ? `${contact.last_message.from_me ? 'You: ' : ''}${contact.last_message.body}`
                            : `${ROLE_LABEL[contact.role]}${contact.section ? ` · ${contact.section}` : contact.organization ? ` · ${contact.organization}` : ''}`}
                        </span>
                        {contact.unread > 0 && <span className="chat-unread" aria-label={`${contact.unread} unread`}>{contact.unread}</span>}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </aside>

        <section className="chat-main" aria-label="Conversation">
          {selected ? (
            <Conversation key={selected.user_id} contact={selected} onBack={() => select(null)} onChanged={loadContacts} />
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

function Conversation({ contact, onBack, onChanged }: { contact: ChatContact; onBack: () => void; onChanged: () => void }) {
  const [messages, setMessages] = useState<ChatMessage[] | null>(null);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const endRef = useRef<HTMLDivElement>(null);
  const lastIdRef = useRef<number | null>(null);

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

  // Scroll to the newest message when one arrives.
  useEffect(() => {
    const last = messages?.[messages.length - 1]?.message_id ?? null;
    if (last !== lastIdRef.current) {
      lastIdRef.current = last;
      endRef.current?.scrollIntoView({ block: 'end' });
    }
  }, [messages]);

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

  const remove = async (message: ChatMessage) => {
    if (!window.confirm('Delete this message for both of you?')) return;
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
    <>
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
        ) : messages.length === 0 ? (
          <p className="chat-start">No messages yet. Say hello to {contact.name}.</p>
        ) : messages.map(message => {
          const day = new Date(message.created_at).toDateString();
          const showDay = day !== lastDay;
          lastDay = day;
          return (
            <div key={message.message_id}>
              {showDay && <div className="chat-day"><span>{formatDate(message.created_at)}</span></div>}
              <div className={`chat-bubble-row ${message.from_me ? 'mine' : 'theirs'}`}>
                <div className="chat-bubble" title={formatDateTime(message.created_at)}>
                  <p>{message.body}</p>
                  <span className="chat-bubble-meta">
                    {new Date(message.created_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
                    {message.from_me && <> · {message.read_at ? 'Seen' : 'Sent'}</>}
                  </span>
                </div>
                {message.from_me && (
                  <button type="button" className="btn btn-ghost btn-icon chat-delete" aria-label="Delete message" onClick={() => void remove(message)}><TrashIcon size={14} /></button>
                )}
              </div>
            </div>
          );
        })}
        <div ref={endRef} />
      </div>
      <form className="chat-composer" onSubmit={event => void send(event)}>
        <textarea
          className="form-input"
          rows={2}
          maxLength={MAX_LENGTH}
          placeholder={`Message ${contact.name}`}
          aria-label={`Message ${contact.name}`}
          value={draft}
          onChange={event => setDraft(event.target.value)}
          onKeyDown={onKeyDown}
        />
        <button type="submit" className="btn btn-primary" disabled={sending || !draft.trim()}>
          {sending ? <Spinner /> : <SendIcon size={16} />} Send
        </button>
      </form>
      <p className="chat-hint">Enter sends · Shift+Enter starts a new line{draft.length > MAX_LENGTH - 200 ? ` · ${MAX_LENGTH - draft.length} characters left` : ''}</p>
    </>
  );
}
