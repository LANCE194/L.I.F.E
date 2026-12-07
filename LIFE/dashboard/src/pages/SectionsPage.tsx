/**
 * Sections (classes). The administrator creates sections, gives each one trainer and puts trainees
 * in them; each trainer then sees only his own sections' trainees across L.I.F.E. A trainer opens
 * this page to see his sections and who is in them.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { api, type Section, type SectionsResponse, type Trainee } from '../api/client';
import { useAuth } from '../hooks/useAuth';
import { Banner, EmptyState, Modal, PageHeader, Spinner } from '../components/ui';
import { EditIcon, LayersIcon, PlusIcon, TrashIcon, UsersIcon } from '../components/icons';
import { errorMessage } from '../utils/format';
import './SectionsPage.css';

export default function SectionsPage() {
  const { isAdmin } = useAuth();
  const [data, setData] = useState<SectionsResponse | null>(null);
  const [trainees, setTrainees] = useState<Trainee[]>([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    try {
      const [sections, list] = await Promise.all([api.getSections(), api.getTrainees({ is_active: true })]);
      setData(sections);
      setTrainees(list.trainees);
    } catch (err) {
      setError(errorMessage(err, 'Could not load the sections'));
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  return (
    <div className="page sections-page">
      <PageHeader
        title={isAdmin ? 'Sections' : 'My Sections'}
        subtitle={isAdmin
          ? 'Split trainees into sections and give each section a trainer. Each trainer then sees only his own sections: their trainees, sessions, quiz results, reports and messages.'
          : 'The sections the administrator gave you. You see and message only the trainees in these sections.'}
      />
      <Banner kind="error" onDismiss={() => setError('')}>{error}</Banner>
      <Banner kind="success" onDismiss={() => setNotice('')}>{notice}</Banner>
      {!data ? (
        <div className="page-loading"><Spinner size={24} /> Loading sections...</div>
      ) : isAdmin ? (
        <AdminSections data={data} trainees={trainees} reload={load} onNotice={setNotice} onError={setError} />
      ) : (
        <TrainerSections sections={data.sections} trainees={trainees} sectioning={data.sectioning} limit={data.max_trainees_per_trainer} mine={data.my_trainees ?? 0} />
      )}
    </div>
  );
}

function TrainerSections({ sections, trainees, sectioning, limit, mine }: { sections: Section[]; trainees: Trainee[]; sectioning: boolean; limit: number; mine: number }) {
  if (!sectioning) {
    return <Banner kind="info">The administrator has not made any sections yet, so you can see every trainee.</Banner>;
  }
  if (sections.length === 0) {
    return (
      <div className="card"><EmptyState icon={<LayersIcon size={28} />} title="You have no section yet">
        <p>Ask the administrator to give you a section. Until then you cannot see any trainees.</p>
      </EmptyState></div>
    );
  }
  return (
    <>
    <p className="section-load"><LoadMeter value={mine} limit={limit} /> You have {mine} of {limit} trainees (the most one trainer can have).</p>
    <div className="section-grid">
      {sections.map(section => {
        const members = trainees.filter(t => t.section_id === section.section_id);
        return (
          <section key={section.section_id} className="card section-card">
            <div className="card-header">
              <div>
                <h2 className="card-title">{section.name}</h2>
                <div className="card-subtitle">{section.trainees} active trainee{section.trainees === 1 ? '' : 's'}{section.description ? ` · ${section.description}` : ''}</div>
              </div>
            </div>
            <ul className="section-members">
              {members.length === 0 && <li className="text-muted">No trainees in this section yet.</li>}
              {members.map(t => (
                <li key={t.trainee_id}><span>{t.full_name}</span><span className="text-muted">{t.organization || ''}</span></li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
    </>
  );
}

/** A small bar: how full a trainer is (amber from 90%, red when full). */
function LoadMeter({ value, limit }: { value: number; limit: number }) {
  const pct = Math.min(100, Math.round((value / Math.max(1, limit)) * 100));
  const tone = value >= limit ? 'full' : pct >= 90 ? 'near' : '';
  return <span className={`load-meter ${tone}`} aria-hidden="true"><span style={{ width: `${pct}%` }} /></span>;
}

function AdminSections({ data, trainees, reload, onNotice, onError }: {
  data: SectionsResponse;
  trainees: Trainee[];
  reload: () => Promise<void>;
  onNotice: (message: string) => void;
  onError: (message: string) => void;
}) {
  const trainers = data.trainers ?? [];
  const limit = data.max_trainees_per_trainer;
  const trainerLabel = (t: { username: string; is_active: boolean; trainees: number }) =>
    `${t.username} (${t.trainees}/${limit})${t.trainees >= limit ? ' full' : ''}${t.is_active ? '' : ' (disabled)'}`;
  const [form, setForm] = useState<{ id: number | null; name: string; description: string; trainer_id: string } | null>(null);
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);
  const [filter, setFilter] = useState<'all' | 'none' | number>('all');
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [target, setTarget] = useState('');
  const [moving, setMoving] = useState(false);

  const shown = useMemo(() => {
    const term = search.trim().toLowerCase();
    return trainees.filter(t =>
      (filter === 'all' || (filter === 'none' ? !t.section_id : t.section_id === filter))
      && (!term || `${t.full_name} ${t.organization ?? ''}`.toLowerCase().includes(term)));
  }, [trainees, filter, search]);
  const allShownSelected = shown.length > 0 && shown.every(t => selected.has(t.trainee_id));

  const openNew = () => { setForm({ id: null, name: '', description: '', trainer_id: '' }); setFormError(''); };
  const openEdit = (section: Section) => {
    setForm({ id: section.section_id, name: section.name, description: section.description ?? '', trainer_id: section.trainer_id ? String(section.trainer_id) : '' });
    setFormError('');
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!form) return;
    if (!form.name.trim()) { setFormError('Enter a section name'); return; }
    setSaving(true);
    try {
      const body = { name: form.name.trim(), description: form.description.trim() || null, trainer_id: form.trainer_id ? Number(form.trainer_id) : null };
      if (form.id) {
        await api.updateSection(form.id, body);
        onNotice(`Saved ${body.name}.`);
      } else {
        const res = await api.createSection({ ...body, description: body.description ?? undefined });
        onNotice(res.message ?? `Section ${body.name} created.`);
      }
      setForm(null);
      await reload();
    } catch (err) {
      setFormError(errorMessage(err, 'Could not save the section'));
    } finally {
      setSaving(false);
    }
  };

  const changeTrainer = async (section: Section, trainerId: string) => {
    try {
      await api.updateSection(section.section_id, { trainer_id: trainerId ? Number(trainerId) : null });
      const name = trainers.find(t => String(t.user_id) === trainerId)?.username;
      onNotice(name ? `${section.name} is now handled by ${name}.` : `${section.name} has no trainer now.`);
      await reload();
    } catch (err) {
      onError(errorMessage(err, 'Could not change the trainer'));
    }
  };

  const remove = async (section: Section) => {
    const count = section.trainees + section.inactive_trainees;
    if (!window.confirm(`Delete section ${section.name}?${count ? ` Its ${count} trainee(s) are kept, without a section (only administrators see them).` : ''}`)) return;
    try {
      onNotice((await api.deleteSection(section.section_id)).message);
      if (filter === section.section_id) setFilter('all');
      await reload();
    } catch (err) {
      onError(errorMessage(err, 'Could not delete the section'));
    }
  };

  const move = async () => {
    if (selected.size === 0 || !target) return;
    setMoving(true);
    try {
      const sectionId = target === 'none' ? null : Number(target);
      const res = await api.assignSection(sectionId, [...selected]);
      const name = sectionId ? data.sections.find(s => s.section_id === sectionId)?.name : null;
      onNotice(`${res.moved} trainee${res.moved === 1 ? '' : 's'} moved ${name ? `to ${name}` : 'out of their section'}.`);
      setSelected(new Set());
      await reload();
    } catch (err) {
      onError(errorMessage(err, 'Could not move the trainees'));
    } finally {
      setMoving(false);
    }
  };

  const toggle = (id: number) => setSelected(current => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  return (
    <>
      {!data.sectioning ? (
        <Banner kind="info">
          No sections yet, so every trainer sees every trainee. When you create the first section, each trainer will see only the trainees in his own sections, so put your trainees in sections right after.
        </Banner>
      ) : data.unassigned_trainees ? (
        <Banner kind="warning">
          {data.unassigned_trainees} active trainee{data.unassigned_trainees === 1 ? ' has' : 's have'} no section. Only administrators can see {data.unassigned_trainees === 1 ? 'this trainee' : 'them'}; no trainer can.
        </Banner>
      ) : null}
      <p className="section-load-note">Each trainer can have at most <strong>{limit}</strong> active trainees across his sections (change it in Settings &amp; Backup → Session). The numbers next to each trainer show how many he has now.</p>
      {trainers.length === 0 && (
        <Banner kind="info">There are no trainer accounts yet. Create them in Settings &amp; Backup → User accounts (Role: Trainer), then give each a section here.</Banner>
      )}

      <div className="section-toolbar">
        <h2 className="section-heading">{data.sections.length} section{data.sections.length === 1 ? '' : 's'}</h2>
        <button type="button" className="btn btn-primary" onClick={openNew}><PlusIcon size={16} /> New section</button>
      </div>

      {data.sections.length > 0 && (
        <div className="section-grid">
          {data.sections.map(section => (
            <section key={section.section_id} className={`card section-card ${filter === section.section_id ? 'selected' : ''}`}>
              <div className="card-header">
                <div style={{ minWidth: 0 }}>
                  <h3 className="card-title">{section.name}</h3>
                  {section.description && <div className="card-subtitle">{section.description}</div>}
                </div>
                <div className="section-card-actions">
                  <button type="button" className="btn btn-ghost btn-icon" aria-label={`Edit ${section.name}`} title="Rename or edit" onClick={() => openEdit(section)}><EditIcon size={15} /></button>
                  <button type="button" className="btn btn-ghost btn-icon text-danger" aria-label={`Delete ${section.name}`} title="Delete section" onClick={() => void remove(section)}><TrashIcon size={15} /></button>
                </div>
              </div>
              <div className="card-body section-card-body">
                <label className="form-label" htmlFor={`trainer-${section.section_id}`}>Trainer</label>
                <select id={`trainer-${section.section_id}`} className="form-select" value={section.trainer_id ?? ''} onChange={event => void changeTrainer(section, event.target.value)}>
                  <option value="">No trainer yet</option>
                  {trainers.map(t => <option key={t.user_id} value={t.user_id}>{trainerLabel(t)}</option>)}
                </select>
                {section.trainer_active === false && <p className="form-help text-danger">This trainer's account is disabled.</p>}
                {(() => {
                  const t = trainers.find(x => x.user_id === section.trainer_id);
                  return t ? <p className="form-help section-trainer-load"><LoadMeter value={t.trainees} limit={limit} /> {t.username} has {t.trainees} of {limit} trainees</p> : null;
                })()}
                <button type="button" className="section-count" onClick={() => setFilter(filter === section.section_id ? 'all' : section.section_id)}>
                  <UsersIcon size={15} /> {section.trainees} trainee{section.trainees === 1 ? '' : 's'}
                  <span className="text-muted">{filter === section.section_id ? ' · showing below' : ' · show'}</span>
                </button>
              </div>
            </section>
          ))}
        </div>
      )}

      {data.sections.length > 0 && (
        <div className="card section-assign">
          <div className="card-header">
            <div>
              <h2 className="card-title">Put trainees in sections</h2>
              <div className="card-subtitle">Tick trainees, choose a section and press Move. Active trainees are listed.</div>
            </div>
          </div>
          <div className="filters-bar section-assign-filters">
            <div className="filter-group" style={{ flex: 1, minWidth: 200 }}>
              <label className="form-label" htmlFor="sec-search">Search</label>
              <input id="sec-search" type="search" className="form-input" placeholder="Name or organization" value={search} onChange={event => setSearch(event.target.value)} />
            </div>
            <div className="filter-group">
              <label className="form-label" htmlFor="sec-filter">Show</label>
              <select id="sec-filter" className="form-select" value={String(filter)} onChange={event => setFilter(event.target.value === 'all' || event.target.value === 'none' ? event.target.value : Number(event.target.value))}>
                <option value="all">All trainees</option>
                <option value="none">No section</option>
                {data.sections.map(s => <option key={s.section_id} value={s.section_id}>{s.name}</option>)}
              </select>
            </div>
            <div className="filter-group">
              <label className="form-label" htmlFor="sec-target">Move selected to</label>
              <select id="sec-target" className="form-select" value={target} onChange={event => setTarget(event.target.value)}>
                <option value="">Choose a section...</option>
                {data.sections.map(s => {
                  const t = trainers.find(x => x.user_id === s.trainer_id);
                  return <option key={s.section_id} value={s.section_id}>{s.name}{t ? ` (${t.username}, ${t.trainees}/${limit})` : s.trainer_username ? ` (${s.trainer_username})` : ''}</option>;
                })}
                <option value="none">No section</option>
              </select>
            </div>
            <button type="button" className="btn btn-primary section-move" disabled={moving || selected.size === 0 || !target} onClick={() => void move()}>
              {moving ? <Spinner /> : null} Move {selected.size || ''}
            </button>
          </div>
          {shown.length === 0 ? (
            <EmptyState icon={<UsersIcon />} title="No trainees here"><p>{trainees.length ? 'Try another filter.' : 'Add trainees on the Trainees page first.'}</p></EmptyState>
          ) : (
            <div className="table-container">
              <table className="table">
                <thead>
                  <tr>
                    <th style={{ width: 44 }}>
                      <input type="checkbox" aria-label="Select all shown" checked={allShownSelected}
                        onChange={() => setSelected(current => {
                          const next = new Set(current);
                          shown.forEach(t => (allShownSelected ? next.delete(t.trainee_id) : next.add(t.trainee_id)));
                          return next;
                        })} />
                    </th>
                    <th>Name</th><th>Organization</th><th>Section</th><th>Trainer</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map(t => (
                    <tr key={t.trainee_id} className={selected.has(t.trainee_id) ? 'row-selected' : ''} onClick={() => toggle(t.trainee_id)}>
                      <td><input type="checkbox" aria-label={`Select ${t.full_name}`} checked={selected.has(t.trainee_id)} onChange={() => toggle(t.trainee_id)} onClick={event => event.stopPropagation()} /></td>
                      <td><strong>{t.full_name}</strong></td>
                      <td>{t.organization || <span className="text-muted">—</span>}</td>
                      <td>{t.section_name ? <span className="badge badge-neutral">{t.section_name}</span> : <span className="badge badge-warning">No section</span>}</td>
                      <td>{t.section_trainer || <span className="text-muted">—</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {form && (
        <Modal
          title={form.id ? 'Edit section' : 'New section'}
          subtitle="For example BSN 2-A, Red Cross Youth - Saturday class or Batch 3."
          onClose={() => setForm(null)}
          size="sm"
          actions={(
            <>
              <button type="button" className="btn btn-secondary" onClick={() => setForm(null)}>Cancel</button>
              <button type="submit" form="section-form" className="btn btn-primary" disabled={saving}>{saving ? <><Spinner /> Saving...</> : form.id ? 'Save' : 'Create section'}</button>
            </>
          )}
        >
          <form id="section-form" onSubmit={event => void save(event)}>
            <Banner kind="error" onDismiss={() => setFormError('')}>{formError}</Banner>
            <div className="form-group">
              <label className="form-label" htmlFor="section-name">Section name</label>
              <input id="section-name" className="form-input" maxLength={80} autoFocus value={form.name} onChange={event => setForm({ ...form, name: event.target.value })} />
            </div>
            <div className="form-group">
              <label className="form-label" htmlFor="section-trainer">Trainer</label>
              <select id="section-trainer" className="form-select" value={form.trainer_id} onChange={event => setForm({ ...form, trainer_id: event.target.value })}>
                <option value="">No trainer yet</option>
                {trainers.map(t => <option key={t.user_id} value={t.user_id}>{trainerLabel(t)}</option>)}
              </select>
              <p className="form-help">One trainer per section. A trainer can handle several sections.</p>
            </div>
            <div className="form-group">
              <label className="form-label" htmlFor="section-description">Description (optional)</label>
              <input id="section-description" className="form-input" maxLength={300} value={form.description} onChange={event => setForm({ ...form, description: event.target.value })} placeholder="Schedule, room or notes" />
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}
