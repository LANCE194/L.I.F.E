/**
 * Trainee motivation and coaching panels (My Progress, and the staff trainee profile):
 *   CoachingCard      - recurring mistakes with a practice drill each, and strengths
 *   BadgeGrid         - achievements, earned and still to earn
 *   GoalAndStreak     - weekly practice goal (editable by the trainee) and day streak
 *   AnnouncementsFeed - messages from admins
 */

import { useState } from 'react';
import type { Achievements, Announcement, CoachingTip, CoachingTips } from '../api/types';
import { formatDate } from '../utils/format';
import { CheckCircleIcon, InfoIcon, MedalIcon, SparkleIcon, TrophyIcon } from './icons';
import { Spinner } from './ui';
import './TraineeMotivation.css';

export function CoachingCard({ coaching, audience = 'trainee', onAssign }: { coaching: CoachingTips; audience?: 'trainee' | 'staff'; onAssign?: (tip: CoachingTip) => void }) {
  if (!coaching.based_on) return null;
  const you = audience === 'trainee';
  return (
    <section className="card coaching-card">
      <div className="card-header">
        <div>
          <h2 className="card-title"><SparkleIcon size={18} /> {you ? 'Your coaching tips' : 'Coaching tips'}</h2>
          <div className="card-subtitle">From the last {coaching.based_on} session{coaching.based_on === 1 ? '' : 's'}</div>
        </div>
      </div>
      <div className="card-body">
        {coaching.focus.length === 0 ? (
          <p className="coaching-none"><CheckCircleIcon size={18} /> No recurring problems found. {you ? 'Keep practising to make it automatic.' : ''}</p>
        ) : (
          <ol className="coaching-list">
            {coaching.focus.map(tip => (
              <li key={tip.key} className={`importance-${tip.importance}`}>
                <div className="coaching-title">
                  <strong>{tip.title}</strong>
                  <span className={`badge ${tip.importance === 'high' ? 'badge-danger' : tip.importance === 'medium' ? 'badge-warning' : 'badge-neutral'}`}>
                    {tip.importance === 'high' ? 'Top priority' : tip.importance === 'medium' ? 'Work on this' : 'Fine-tune'}
                  </span>
                </div>
                <p className="coaching-detail">{tip.detail}</p>
                <p className="coaching-drill"><strong>Drill:</strong> {tip.drill}</p>
                {onAssign && (
                  <button type="button" className="btn btn-ghost btn-sm" style={{ marginTop: 6 }} onClick={() => onAssign(tip)}>
                    Assign as practice
                  </button>
                )}
              </li>
            ))}
          </ol>
        )}
        {coaching.strengths.length > 0 && (
          <div className="coaching-strengths">
            <strong>{you ? 'What you do well' : 'Strengths'}</strong>
            <ul>{coaching.strengths.map(text => <li key={text}><CheckCircleIcon size={14} /> {text}</li>)}</ul>
          </div>
        )}
      </div>
    </section>
  );
}

export function BadgeGrid({ achievements, compact = false }: { achievements: Achievements; compact?: boolean }) {
  const earned = achievements.badges.filter(badge => badge.earned).length;
  return (
    <section className="card badges-card">
      <div className="card-header">
        <div>
          <h2 className="card-title"><MedalIcon size={18} /> Badges</h2>
          <div className="card-subtitle">{earned} of {achievements.badges.length} earned</div>
        </div>
      </div>
      <div className="card-body">
        <ul className={`badge-grid ${compact ? 'compact' : ''}`}>
          {achievements.badges.map(badge => (
            <li key={badge.key} className={badge.earned ? 'earned' : 'locked'} title={badge.earned && badge.earned_at ? `Earned ${formatDate(badge.earned_at)}` : badge.description}>
              <span className="badge-medal" aria-hidden="true">{badge.earned ? <TrophyIcon size={18} /> : <MedalIcon size={18} />}</span>
              <span className="badge-text">
                <strong>{badge.title}</strong>
                <small>{badge.earned && badge.earned_at ? `Earned ${formatDate(badge.earned_at)}` : badge.description}</small>
                {!badge.earned && badge.progress && (
                  <span className="badge-progress" aria-label={`${badge.progress.value} of ${badge.progress.target}`}>
                    <span style={{ width: `${Math.round((badge.progress.value / badge.progress.target) * 100)}%` }} />
                  </span>
                )}
              </span>
              <span className="sr-only">{badge.earned ? 'Earned' : 'Not earned yet'}</span>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

export function GoalAndStreak({ achievements, onSaveGoal }: { achievements: Achievements; onSaveGoal?: (goal: number) => Promise<void> }) {
  const { weekly_goal: goal, streak } = achievements;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(goal.goal);
  const [saving, setSaving] = useState(false);
  const pct = Math.min(100, Math.round((goal.this_week / goal.goal) * 100));

  const save = async () => {
    if (!onSaveGoal) return;
    setSaving(true);
    try {
      await onSaveGoal(draft);
      setEditing(false);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="goal-streak">
      <section className="card goal-card">
        <div className="card-body">
          <div className="goal-head">
            <span className="goal-label">This week</span>
            {onSaveGoal && !editing && <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setDraft(goal.goal); setEditing(true); }}>Change goal</button>}
          </div>
          {editing ? (
            <div className="goal-edit">
              <label htmlFor="weekly-goal">Sessions per week</label>
              <input id="weekly-goal" type="number" min={1} max={14} className="form-input" value={draft} onChange={event => setDraft(Math.max(1, Math.min(14, Number(event.target.value) || 1)))} />
              <button type="button" className="btn btn-primary btn-sm" onClick={() => void save()} disabled={saving}>{saving ? <Spinner size={14} /> : 'Save'}</button>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setEditing(false)}>Cancel</button>
            </div>
          ) : (
            <>
              <div className="goal-value"><strong>{goal.this_week}</strong> / {goal.goal} sessions</div>
              <div className="goal-bar" role="progressbar" aria-valuemin={0} aria-valuemax={goal.goal} aria-valuenow={goal.this_week} aria-label="Weekly goal progress">
                <span style={{ width: `${pct}%` }} className={goal.met ? 'met' : ''} />
              </div>
              <div className="goal-hint">{goal.met ? 'Goal reached this week. Well done!' : `${goal.goal - goal.this_week} more to reach your weekly goal`}</div>
            </>
          )}
        </div>
      </section>
      <section className="card streak-card">
        <div className="card-body">
          <span className="goal-label">Day streak</span>
          <div className="goal-value"><strong>{streak.current}</strong> day{streak.current === 1 ? '' : 's'}</div>
          <div className="goal-hint">Best: {streak.best} day{streak.best === 1 ? '' : 's'} in a row</div>
        </div>
      </section>
    </div>
  );
}

export function AnnouncementsFeed({ announcements }: { announcements: Announcement[] }) {
  if (!announcements.length) return null;
  return (
    <section className="announcements-feed" aria-label="Announcements">
      {announcements.slice(0, 3).map(item => (
        <article key={item.announcement_id} className={`announcement ${item.pinned ? 'pinned' : ''}`}>
          <InfoIcon size={18} />
          <div>
            <strong>{item.title}</strong>
            {item.body && <p>{item.body}</p>}
            <small>{item.created_by ? `${item.created_by} · ` : ''}{formatDate(item.created_at)}{item.expires_at ? ` · until ${formatDate(item.expires_at)}` : ''}</small>
          </div>
        </article>
      ))}
    </section>
  );
}
