/**
 * Competency and refresher status (skill retention): a badge for lists, and a card with the
 * checklist of requirements for My Progress and the staff trainee profile.
 */

import type { Competency, CompetencyState } from '../api/types';
import { formatDate } from '../utils/format';
import { CheckCircleIcon, ShieldIcon, WarningIcon } from './icons';
import './Competency.css';

export const COMPETENCY_BADGE: Record<CompetencyState, string> = {
  competent: 'badge-success',
  due_soon: 'badge-warning',
  refresher_due: 'badge-danger',
  in_training: 'badge-info',
  not_started: 'badge-neutral',
};

export function CompetencyBadge({ competency }: { competency: Competency }) {
  const title = competency.expires_at
    ? `${competency.status === 'refresher_due' ? 'Expired' : 'Valid until'} ${formatDate(competency.expires_at)}`
    : `${competency.remaining} requirement${competency.remaining === 1 ? '' : 's'} still to meet`;
  return <span className={`badge ${COMPETENCY_BADGE[competency.status]}`} title={title}>{competency.label}</span>;
}

export function CompetencyCard({ competency, audience = 'trainee' }: { competency: Competency; audience?: 'trainee' | 'staff' }) {
  const you = audience === 'trainee';
  const headline = (() => {
    switch (competency.status) {
      case 'competent':
        return `${you ? 'You are competent' : 'Competent'} until ${formatDate(competency.expires_at!)} (${competency.days_left} days left).`;
      case 'due_soon':
        return `Competency ends on ${formatDate(competency.expires_at!)} (${competency.days_left} day${competency.days_left === 1 ? '' : 's'} left). Plan a refresher assessment.`;
      case 'refresher_due':
        return `Competency ended on ${formatDate(competency.expires_at!)}. CPR skills fade over time: a refresher assessment is due.`;
      case 'in_training':
        return `${competency.remaining} of ${competency.criteria.length} requirements still to meet.`;
      default:
        return `No sessions yet. ${you ? 'Practise, then ask your trainer for an assessment.' : 'Start with practice sessions, then an assessment.'}`;
    }
  })();
  return (
    <section className={`card competency-card status-${competency.status}`}>
      <div className="card-header">
        <div>
          <h2 className="card-title"><ShieldIcon size={18} /> Competency</h2>
          <div className="card-subtitle">Assessment valid for {competency.refresher_days} days, then a refresher is due</div>
        </div>
        <CompetencyBadge competency={competency} />
      </div>
      <div className="card-body">
        <p className="competency-headline">
          {competency.status === 'refresher_due' || competency.status === 'due_soon' ? <WarningIcon size={16} /> : null} {headline}
        </p>
        <ul className="competency-criteria">
          {competency.criteria.map(item => (
            <li key={item.key} className={item.met ? 'met' : 'unmet'}>
              <span className="criterion-mark" aria-hidden="true">{item.met ? <CheckCircleIcon size={16} /> : <span className="criterion-dot" />}</span>
              <span className="criterion-text">
                <strong>{item.label}</strong>
                <small>{item.detail}{item.date ? ` · ${formatDate(item.date)}` : ''}</small>
              </span>
              <span className="sr-only">{item.met ? 'Met' : 'Not met yet'}</span>
            </li>
          ))}
        </ul>
        {competency.status !== 'competent' && (
          <p className="form-help competency-how">
            {you
              ? 'How to get assessed: ask your trainer to run an actual session with Test mode on and record their observation; take the CPR Quiz from the menu.'
              : 'To assess: run an actual session with Test mode on, record the trainer observation at the end, and have the trainee take the CPR Quiz on their account.'}
          </p>
        )}
      </div>
    </section>
  );
}
