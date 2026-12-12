/**
 * L.I.F.E. Live Session Page
 *
 * Flow: select trainee -> camera preview (Ready) -> 3-2-1 countdown -> In Progress -> Completed.
 * The camera runs during Ready so the trainee can get into position before the timer starts,
 * and Start is only enabled once a person and the tracked arm are visible.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, ApiError, type ProcedureSteps, type Session, type Settings, type Trainee } from '../api/client';
import { loadOfflineCopy, saveOfflineCopy } from '../offline/offlineData';
import { useOutbox } from '../hooks/useOutbox';
import { useAuth } from '../hooks/useAuth';
import { useChoicePreference, usePreference } from '../hooks/usePreference';
import { CameraView, type CameraStatus } from '../components/CameraView';
import { FeedbackOverlay, type SessionPhase } from '../components/FeedbackOverlay';
import { SessionSummary, type SummaryData } from '../components/SessionSummary';
import { Banner, Modal } from '../components/ui';
import { CheckCircleIcon, CloseIcon, HistoryIcon, PlayIcon, RefreshIcon, StopIcon, VolumeIcon, VolumeOffIcon } from '../components/icons';
import { SessionPipeline, snapshotKey, type PipelineSnapshot } from '../vision/pipeline';
import { Metronome } from '../utils/metronome';
import { errorMessage, formatDateTime, formatDuration } from '../utils/format';
import type { SessionMetrics, TraineeSessionType } from '../api/types';
import { DEFAULT_SETTINGS, sanitizeSettings } from '../utils/settingsSchema';
import { CHECKLIST as PROCEDURE_STEP_ITEMS, EMPTY_PROCEDURE_STEPS } from '../cpr/protocol';
import {
  AED_STEPS, breathPromptOverdue, compressionsInCycle, compressionsPastCycle, compressionsPerCycle, currentStep, evaluateProcedure, initialCycle,
  preCompressionStepsDone, restartCycle, tickInOrder, updateCycle,
  type AedOutcome, type CprMode, type CycleState, type Rescuers, type Victim,
} from '../cpr/flow';
import { CprStepper, type AedView } from '../components/CprStepper';
import { pose } from '../vision/pose';
import { aedStepText, CUE_LANGUAGES, cueText, pickVoice, promptText, speechLanguage, type CueLanguage } from '../vision/cueText';
import { compressionFraction } from '../../../server/lib/ccf.js';
import { fatigueAnalysis } from '../../../server/lib/fatigue.js';
import { ObservationForm } from '../components/ObservationForm';
import './LiveSessionPage.css';

const COUNTDOWN_SECONDS = 3;
const LIVE_UPDATE_MS = 2000;
const MIN_PERSON_FRAME_RATIO = 0.5;

type SaveState =
  | { kind: 'saving' }
  | { kind: 'saved' }
  | { kind: 'queued'; message: string }
  | { kind: 'rejected'; message: string }
  | { kind: 'invalid'; message: string };

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return Boolean(target.closest('input, select, textarea, button, a, [contenteditable="true"], [role="dialog"]'));
}

export function LiveSessionPage() {
  const navigate = useNavigate();
  const { saveSession } = useOutbox();
  // Trainee accounts train as themselves: no trainee picker, own profile only. They choose
  // Practice (default) or an Actual session; the server records which one it was.
  const { isTrainee, user } = useAuth();
  const userId = user?.user_id ?? null;
  /** Offline mode: when the trainee list and settings were copied to this computer. */
  const [offlineCopyFrom, setOfflineCopyFrom] = useState<string | null>(null);
  const [traineeSessionType, setTraineeSessionType] = useState<TraineeSessionType>('practice');
  const traineeSessionTypeRef = useRef(traineeSessionType);
  traineeSessionTypeRef.current = traineeSessionType;

  const [trainees, setTrainees] = useState<Trainee[]>([]);
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [settingCorrections, setSettingCorrections] = useState<string[]>([]);
  const [selectedTraineeId, setSelectedTraineeId] = useState<number | null>(null);
  const [phase, setPhase] = useState<SessionPhase>('Setup');
  const [countdown, setCountdown] = useState<number | null>(null);
  const [snapshot, setSnapshot] = useState<PipelineSnapshot | null>(null);
  const [cameraStatus, setCameraStatus] = useState<CameraStatus>({ modelReady: false, cameraOn: false, error: null });
  const [elapsedSec, setElapsedSec] = useState(0);
  const [procedureSteps, setProcedureSteps] = useState<ProcedureSteps>({ ...EMPTY_PROCEDURE_STEPS });
  const [summaryData, setSummaryData] = useState<SummaryData | null>(null);
  const [showSummary, setShowSummary] = useState(false);
  const [saveState, setSaveState] = useState<SaveState | null>(null);
  const [metronomeOn, setMetronomeOn] = usePreference('life_metronome', false);
  const [voiceOn, setVoiceOn] = usePreference('life_voice_cues', false);
  // Test mode: no coaching cues, metronome or live figures, to measure unaided performance.
  const [testMode, setTestMode] = usePreference('life_test_mode', false);
  const testModeRef = useRef(testMode);
  testModeRef.current = testMode;
  const [cueLanguage, setCueLanguage] = useChoicePreference<CueLanguage>('life_cue_language', 'en', CUE_LANGUAGES);
  const [savedSessionId, setSavedSessionId] = useState<number | null>(null);
  const [beat, setBeat] = useState(false);
  const [fingersOn, setFingersOn] = usePreference('life_finger_tracking', true);
  const [breathsMode, setBreathsMode] = usePreference('life_cpr_breaths', true);
  const cprMode: CprMode = breathsMode ? 'breaths' : 'hands-only';
  const [victim, setVictim] = useChoicePreference<Victim>('life_cpr_victim', 'adult', ['adult', 'child', 'infant']);
  const [rescuerChoice, setRescuerChoice] = useChoicePreference<'1' | '2'>('life_cpr_rescuers', '1', ['1', '2']);
  const rescuers: Rescuers = rescuerChoice === '2' ? 2 : 1;
  const perCycle = compressionsPerCycle(victim, rescuers);
  const perCycleRef = useRef(perCycle);
  perCycleRef.current = perCycle;
  const [cycle, setCycle] = useState<CycleState>(() => initialCycle());
  const [aed, setAed] = useState<AedView>({ active: false, step: 0, shocks: 0, used: false });
  const [skipPreSteps, setSkipPreSteps] = useState(false);
  const [resumeCueUntil, setResumeCueUntil] = useState(0);
  const cycleRef = useRef(cycle);
  cycleRef.current = cycle;
  const aedRef = useRef(aed);
  aedRef.current = aed;
  const cprModeRef = useRef(cprMode);
  cprModeRef.current = cprMode;

  const pipeline = useMemo(() => new SessionPipeline(), []);
  const metronome = useMemo(() => new Metronome(), []);
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const snapshotRef = useRef<PipelineSnapshot | null>(null);
  const snapshotKeyRef = useRef('');
  const startTimeRef = useRef(0);
  const countdownTimerRef = useRef<number | null>(null);
  const clientSessionIdRef = useRef<string | null>(null);
  const previousSessionRef = useRef<Session | null>(null);
  const procedureRef = useRef(procedureSteps);
  procedureRef.current = procedureSteps;
  const selectedTraineeRef = useRef<number | null>(null);
  selectedTraineeRef.current = selectedTraineeId;

  const selectedTrainee = trainees.find(trainee => trainee.trainee_id === selectedTraineeId) ?? null;
  const durationSec = settings.session_duration_sec;

  // ---- Load trainees and settings ----
  // Each online load is copied to this computer, so the Live Session can start in an emergency
  // when the server cannot be reached (results are then kept by the outbox and uploaded later).
  useEffect(() => {
    type LiveCopy = { trainees: Trainee[]; settings: Settings; previous: Session | null };
    const apply = (copy: LiveCopy) => {
      setTrainees(copy.trainees);
      if (isTrainee && copy.trainees[0]) setSelectedTraineeId(copy.trainees[0].trainee_id);
      if (isTrainee) previousSessionRef.current = copy.previous;
      const { settings: safe, corrections } = sanitizeSettings(copy.settings);
      setSettings(safe);
      setSettingCorrections(corrections);
    };
    (async () => {
      try {
        let loaded: LiveCopy;
        if (isTrainee) {
          const [mine, settingsRes] = await Promise.all([api.getMyProgress(), api.getSettings()]);
          const me: Trainee = {
            trainee_id: mine.trainee.trainee_id,
            full_name: mine.trainee.full_name,
            organization: mine.trainee.organization,
            notes: null,
            consent_given: Boolean(mine.trainee.consent_given),
            is_active: mine.trainee.is_active !== false,
            date_registered: mine.trainee.date_registered,
          };
          loaded = { trainees: [me], settings: settingsRes.settings, previous: mine.sessions[0] ?? null };
        } else {
          const [traineesRes, settingsRes] = await Promise.all([
            api.getTrainees({ is_active: true }),
            api.getSettings(),
          ]);
          loaded = { trainees: traineesRes.trainees, settings: settingsRes.settings, previous: null };
        }
        apply(loaded);
        setOfflineCopyFrom(null);
        // The offline copy keeps only what a session needs: names, organization and consent (no notes).
        if (userId !== null) saveOfflineCopy('live', userId, { ...loaded, trainees: loaded.trainees.map(trainee => ({ ...trainee, notes: null })) });
      } catch (err) {
        const unreachable = err instanceof ApiError && (err.status === 0 || err.status >= 502);
        const stored = unreachable && userId !== null ? loadOfflineCopy<LiveCopy>('live', userId) : null;
        if (stored) {
          apply(stored.data);
          setOfflineCopyFrom(stored.savedAt);
        } else if (unreachable) {
          setError('Working offline, and this computer has no saved trainee list yet: sign in once while online on this computer so the list is saved here. It loads by itself when the connection returns.');
        } else {
          setError(errorMessage(err, 'Failed to load trainees and settings'));
        }
      } finally {
        setLoading(false);
      }
    })();
  }, [isTrainee, userId]);

  useEffect(() => {
    pipeline.setConfig({
      angleThreshold: settings.angle_threshold,
      smoothingWindow: settings.smoothing_window,
      visibilityThreshold: settings.visibility_threshold,
      minPeakDistanceMs: settings.min_peak_distance_ms,
      peakProminence: settings.peak_prominence,
      bpmMin: settings.bpm_min,
      bpmMax: settings.bpm_max,
      bpmWindowIntervals: settings.bpm_window_intervals,
    });
    metronome.setBpm(settings.metronome_bpm);
  }, [settings, pipeline, metronome]);

  const cameraConfig = useMemo(() => ({
    width: settings.camera_width,
    height: settings.camera_height,
    frameRate: settings.camera_framerate,
  }), [settings.camera_width, settings.camera_height, settings.camera_framerate]);

  // ---- Trainee selection ----
  useEffect(() => {
    if (!selectedTraineeId) {
      previousSessionRef.current = null;
      setPhase('Setup');
      return;
    }
    setPhase(current => (current === 'Setup' ? 'Ready' : current));
    // Trainee accounts: the previous session already came with their own progress (set while
    // loading), so it must not be cleared here.
    if (isTrainee) return;
    previousSessionRef.current = null;
    let cancelled = false; // a slower answer for a previously chosen trainee is ignored
    api.getSessions({ trainee_id: selectedTraineeId, limit: 1 })
      .then(res => { if (!cancelled) previousSessionRef.current = res.sessions[0] ?? null; })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [selectedTraineeId, isTrainee]);

  const handleSnapshot = useCallback((next: PipelineSnapshot) => {
    snapshotRef.current = next;
    // The page re-renders only when something shown changed (not 10 times per second regardless).
    const key = snapshotKey(next);
    if (key !== snapshotKeyRef.current) {
      snapshotKeyRef.current = key;
      setSnapshot(next);
    }
    if (phaseRef.current !== 'In Progress') return;
    const total = next.summary.totalCompressions;
    if (total > 0 && !procedureRef.current.cpr_started) {
      setProcedureSteps(steps => ({ ...steps, cpr_started: true }));
    }
    // 30:2 cycle (paused while the AED is in use).
    if (!aedRef.current.active) {
      const updated = updateCycle(cycleRef.current, total, performance.now(), cprModeRef.current, perCycleRef.current);
      if (updated !== cycleRef.current) {
        cycleRef.current = updated;
        setCycle(updated);
      }
      const continued = cprModeRef.current === 'breaths' ? updated.completedCycles >= 1 : total >= perCycleRef.current;
      if (continued && !procedureRef.current.cpr_continued) {
        setProcedureSteps(steps => ({ ...steps, cpr_continued: true }));
      }
    }
  }, []);

  // Finger tracking on/off (the wrist-based hand check works either way).
  useEffect(() => {
    pose.setHandsEnabled(fingersOn);
  }, [fingersOn]);

  // ---- AED (step 5) ----
  const startAed = () => setAed(current => ({ ...current, active: true, step: 0 }));
  const nextAedStep = () => setAed(current => ({ ...current, step: Math.min(current.step + 1, AED_STEPS.length) }));
  const finishAed = (outcome: AedOutcome) => {
    setAed(current => ({ ...current, active: false, step: 0, used: true, shocks: current.shocks + (outcome === 'shock' ? 1 : 0) }));
    setProcedureSteps(steps => ({ ...steps, aed_used: true }));
    const total = snapshotRef.current?.summary.totalCompressions ?? 0;
    const restarted = restartCycle(cycleRef.current, total, performance.now());
    cycleRef.current = restarted;
    setCycle(restarted);
    setResumeCueUntil(performance.now() + 4000);
  };

  // ---- Metronome ----
  useEffect(() => {
    metronome.setOnBeat(() => {
      setBeat(true);
      window.setTimeout(() => setBeat(false), 90);
    });
    return () => metronome.dispose();
  }, [metronome]);

  useEffect(() => {
    const shouldPlay = metronomeOn && !testMode && (phase === 'Countdown' || phase === 'In Progress');
    if (shouldPlay) void metronome.start(settings.metronome_bpm);
    else metronome.stop();
  }, [metronomeOn, testMode, phase, metronome, settings.metronome_bpm]);

  // ---- Spoken cues ----
  // Step prompts (breaths, AED, resume) take priority over the posture/rate coaching cue.
  const now = performance.now();
  const breathPrompt = phase === 'In Progress' && cprMode === 'breaths' && cycle.promptAt !== null && !aed.active;
  const breathOverdue = breathPrompt && breathPromptOverdue(cycle, now);
  // In test mode only the AED steps are shown (an AED speaks its own prompts in real life).
  const cueOverride = phase !== 'In Progress'
    ? null
    : aed.active
      ? { text: aed.step < AED_STEPS.length ? promptText('aedStep', cueLanguage, aedStepText(aed.step, AED_STEPS[aed.step], cueLanguage)) : promptText('aedFollow', cueLanguage), tone: 'warn' as const }
      : testMode
        ? null
      : now < resumeCueUntil
        ? { text: promptText('resumeCpr', cueLanguage), tone: 'bad' as const }
        : breathPrompt && compressionsPastCycle(cycle, snapshot?.summary.totalCompressions ?? 0) >= 3
          ? { text: promptText('giveBreathsNow', cueLanguage), tone: 'bad' as const }
        : breathOverdue
          ? { text: promptText('resumeCompressions', cueLanguage), tone: 'bad' as const }
          : breathPrompt
            ? { text: promptText('breathsDue', cueLanguage, perCycle), tone: 'neutral' as const }
            : null;
  const coachCue = testMode || !snapshot ? null : { text: cueText(snapshot.cue.kind, cueLanguage), tone: snapshot.cue.tone };
  const displayCue = cueOverride ?? coachCue;
  const spokenText = displayCue?.text;
  useEffect(() => {
    if (!voiceOn || phase !== 'In Progress' || !spokenText || !('speechSynthesis' in window)) return;
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(spokenText.replace(/[\u2014:]/g, ','));
    utterance.lang = speechLanguage(cueLanguage);
    const voice = pickVoice(cueLanguage);
    if (voice) utterance.voice = voice;
    utterance.rate = cueLanguage === 'fil' ? 1 : 1.1;
    window.speechSynthesis.speak(utterance);
  }, [spokenText, voiceOn, phase, cueLanguage]);

  // Re-render while a time-based prompt is showing (resume cue, 10 s breath limit).
  const [, setTick] = useState(0);
  useEffect(() => {
    if (phase !== 'In Progress' || (!breathPrompt && resumeCueUntil === 0)) return;
    const timer = window.setInterval(() => {
      setTick(value => value + 1);
      setResumeCueUntil(value => (value !== 0 && performance.now() > value ? 0 : value));
    }, 500);
    return () => window.clearInterval(timer);
  }, [phase, breathPrompt, resumeCueUntil]);

  // ---- Session lifecycle ----
  const clearCountdown = () => {
    if (countdownTimerRef.current !== null) window.clearInterval(countdownTimerRef.current);
    countdownTimerRef.current = null;
    setCountdown(null);
  };

  const beginSession = useCallback(() => {
    pipeline.startScoring();
    startTimeRef.current = performance.now();
    clientSessionIdRef.current = crypto.randomUUID();
    setElapsedSec(0);
    setProcedureSteps(steps => ({ ...steps, cpr_started: false, cpr_continued: false, aed_used: false }));
    const fresh = initialCycle(performance.now());
    cycleRef.current = fresh;
    setCycle(fresh);
    setAed({ active: false, step: 0, shocks: 0, used: false });
    setSummaryData(null);
    setSaveState(null);
    setPhase('In Progress');
  }, [pipeline]);

  const startCountdown = useCallback(() => {
    if (phaseRef.current !== 'Ready' || countdownTimerRef.current !== null) return;
    setError('');
    setPhase('Countdown');
    let remaining = COUNTDOWN_SECONDS;
    setCountdown(remaining);
    countdownTimerRef.current = window.setInterval(() => {
      remaining -= 1;
      if (remaining <= 0) {
        clearCountdown();
        beginSession();
      } else {
        setCountdown(remaining);
      }
    }, 1000);
  }, [beginSession]);

  const finishSession = useCallback(async (reason: 'timer' | 'stopped' | 'camera-error') => {
    if (phaseRef.current !== 'In Progress') return;
    phaseRef.current = 'Completed';
    setPhase('Completed');
    pipeline.stopScoring();
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();

    const traineeId = selectedTraineeRef.current!;
    const trainee = trainees.find(item => item.trainee_id === traineeId);
    const summary = pipeline.summary();
    const quality = pipeline.sessionQuality();
    const compressions = pipeline.compressions();
    const handsPct = pipeline.handsStackedPct();
    const procedure = evaluateProcedure({
      steps: { ...procedureRef.current, cpr_started: procedureRef.current.cpr_started || summary.totalCompressions > 0 },
      mode: cprModeRef.current,
      perCycle: perCycleRef.current,
      cycle: cycleRef.current,
      totalCompressions: summary.totalCompressions,
      elapsedSec: Math.min(durationSec, Math.round((performance.now() - startTimeRef.current) / 1000)),
      aedUsed: aedRef.current.used,
      handsStackedPct: handsPct,
    });
    const elapsed = Math.min(durationSec, Math.round((performance.now() - startTimeRef.current) / 1000));
    setElapsedSec(elapsed);
    const steps = { ...procedureRef.current, cpr_started: procedureRef.current.cpr_started || summary.totalCompressions > 0 };
    const provisionalResult = summary.accuracyPct >= settings.pass_mark_pct ? 'Pass' : 'Needs Improvement';

    const data: SummaryData = {
      traineeName: trainee?.full_name ?? 'Trainee',
      result: provisionalResult,
      resultIsProvisional: true,
      summary,
      durationSec: elapsed,
      compressions,
      startTimestamp: startTimeRef.current,
      avgFps: quality.avgFps,
      previous: previousSessionRef.current,
      procedureDone: Object.values(steps).filter(Boolean).length,
      procedureTotal: PROCEDURE_STEP_ITEMS.length,
      handsStackedPct: handsPct,
      cprMode: cprModeRef.current,
      breathCycles: cycleRef.current.completedCycles,
      compressionsPerCycle: perCycleRef.current,
      procedure,
      ccfPct: compressionFraction(compressions.map(item => item.timestamp), elapsed),
      testMode: testModeRef.current,
      fatigue: fatigueAnalysis(
        compressions.map(item => ({ ts: item.timestamp, bpm: item.bpm, elbow_angle: item.elbowAngle, elbow_locked: item.elbowLocked })),
        { bpmMin: settings.bpm_min, bpmMax: settings.bpm_max },
      ),
    };
    setSummaryData(data);
    setSavedSessionId(null);
    setShowSummary(true);

    const personRatio = quality.totalFrames ? quality.framesWithPerson / quality.totalFrames : 0;
    const invalidReason = reason === 'camera-error'
      ? 'The camera stopped during the session.'
      : quality.totalFrames === 0 || personRatio < MIN_PERSON_FRAME_RATIO
        ? 'The trainee was out of view for most of the session.'
        : summary.totalCompressions === 0
          ? 'No compressions were detected.'
          : summary.scorableCompressions === 0
            ? 'The elbow was not visible at any compression, so none could be scored.'
            : null;

    if (invalidReason) {
      setSaveState({ kind: 'invalid', message: `${invalidReason} This session was not saved, so it will not affect history or statistics.` });
      void api.resetLiveStatus(traineeId).catch(() => undefined);
      return;
    }

    setSaveState({ kind: 'saving' });
    const timeOrigin = performance.timeOrigin;
    const outcome = await saveSession({
      client_session_id: clientSessionIdRef.current ?? crypto.randomUUID(),
      trainee_id: traineeId,
      duration_sec: elapsed,
      total_compressions: summary.totalCompressions,
      avg_bpm: summary.avgBpm ?? 0,
      elbow_lock_pct: summary.elbowLockPct,
      accuracy_pct: summary.accuracyPct,
      counts: {
        correct: summary.correctCompressions,
        incorrect: summary.scorableCompressions - summary.correctCompressions,
        total: summary.totalCompressions,
        unscorable: summary.unscorableCompressions,
        fps: quality.avgFps,
        latency_ms: quality.avgLatencyMs,
        hands_only: cprModeRef.current === 'hands-only' ? 1 : 0,
        compressions_per_cycle: perCycleRef.current,
        rescuers,
        victim_type: victim === 'adult' ? 0 : victim === 'child' ? 1 : 2,
        breath_cycles: cycleRef.current.completedCycles,
        skipped_breaths: cycleRef.current.skippedBreaths,
        aed_shocks: aedRef.current.shocks,
        long_pauses: cycleRef.current.longPauses,
        procedure_pct: procedure.pct,
        test_mode: testModeRef.current ? 1 : 0,
        ...(handsPct !== null ? { hands_stacked_pct: handsPct } : {}),
      },
      procedure_steps: steps,
      ...(isTrainee ? { session_type: traineeSessionTypeRef.current } : {}),
      details: compressions.slice(0, 2000).map(item => ({
        ts: Math.round(timeOrigin + item.timestamp),
        bpm: item.bpm,
        elbow_angle: item.elbowAngle,
        elbow_locked: item.elbowLocked,
      })),
    });

    if (outcome.status === 'saved') {
      // The next session of this trainee is compared with this one.
      if (selectedTraineeRef.current === traineeId) previousSessionRef.current = outcome.session;
      setSummaryData(current => current && {
        ...current, result: outcome.session.result, resultIsProvisional: false, ccfPct: outcome.session.counts.ccf_pct ?? current.ccfPct,
      });
      setSavedSessionId(outcome.session.session_id);
      setSaveState({ kind: 'saved' });
    } else if (outcome.status === 'queued') {
      setSaveState({ kind: 'queued', message: `${outcome.reason} The session is saved on this computer and uploads automatically when the connection returns.` });
    } else if (outcome.status === 'failed') {
      setSaveState({ kind: 'rejected', message: `This session could not be saved: ${outcome.reason} This browser also blocked local storage (for example a private window), so it could not be kept for a later upload. Use a normal browser window for sessions.` });
    } else {
      setSaveState({ kind: 'rejected', message: `The server did not accept this session: ${outcome.reason} It is kept on this computer — fix the problem, then retry it from the "unsynced" badge at the top.` });
    }
  }, [pipeline, trainees, durationSec, settings.pass_mark_pct, saveSession, rescuers, victim, isTrainee]);

  const finishRef = useRef(finishSession);
  finishRef.current = finishSession;

  const resetFlow = () => {
    const fresh = initialCycle();
    cycleRef.current = fresh;
    setCycle(fresh);
    setAed({ active: false, step: 0, shocks: 0, used: false });
    setSkipPreSteps(false);
    setResumeCueUntil(0);
  };

  const cancelSession = useCallback(() => {
    if (phaseRef.current === 'In Progress' &&
        !window.confirm('Cancel this session? Nothing will be saved.')) {
      return;
    }
    clearCountdown();
    pipeline.stopScoring();
    pipeline.reset();
    setProcedureSteps({ ...EMPTY_PROCEDURE_STEPS });
    setElapsedSec(0);
    resetFlow();
    setPhase(selectedTraineeRef.current ? 'Ready' : 'Setup');
    void api.resetLiveStatus(selectedTraineeRef.current).catch(() => undefined);
  }, [pipeline]);

  const newSession = () => {
    setShowSummary(false);
    setSummaryData(null);
    setSaveState(null);
    setProcedureSteps({ ...EMPTY_PROCEDURE_STEPS });
    setElapsedSec(0);
    resetFlow();
    pipeline.reset();
    setPhase(selectedTraineeId ? 'Ready' : 'Setup');
  };

  // Session timer.
  useEffect(() => {
    if (phase !== 'In Progress') return;
    const interval = window.setInterval(() => {
      const elapsed = Math.floor((performance.now() - startTimeRef.current) / 1000);
      setElapsedSec(Math.min(elapsed, durationSec));
      if (elapsed >= durationSec) void finishRef.current('timer');
    }, 250);
    return () => window.clearInterval(interval);
  }, [phase, durationSec]);

  // Camera failure during a session ends it (and it is not saved).
  useEffect(() => {
    if (phase === 'In Progress' && cameraStatus.error) void finishRef.current('camera-error');
  }, [phase, cameraStatus.error]);

  // Live status for the dashboard monitor.
  useEffect(() => {
    if (phase !== 'In Progress') return;
    const send = () => {
      const snap = snapshotRef.current;
      const traineeId = selectedTraineeRef.current;
      if (!snap || !traineeId) return;
      void api.updateLiveStatus({
        trainee_id: traineeId,
        status: 'In Progress',
        accuracy_pct: snap.summary.accuracyPct,
        bpm: snap.currentBpm ?? snap.summary.avgBpm ?? 0,
        elbow_lock_pct: snap.summary.elbowLockPct,
        compressions: snap.summary.totalCompressions,
        elapsed_sec: Math.floor((performance.now() - startTimeRef.current) / 1000),
      }).catch(() => undefined);
    };
    send();
    const interval = window.setInterval(send, LIVE_UPDATE_MS);
    return () => window.clearInterval(interval);
  }, [phase]);

  // Warn before leaving during a session; clean up on unmount.
  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (phaseRef.current === 'In Progress' || phaseRef.current === 'Countdown') {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      if (countdownTimerRef.current !== null) window.clearInterval(countdownTimerRef.current);
      if (phaseRef.current === 'In Progress') void api.resetLiveStatus(selectedTraineeRef.current).catch(() => undefined);
      if ('speechSynthesis' in window) window.speechSynthesis.cancel();
    };
  }, []);

  const consentMissing = Boolean(selectedTrainee && !selectedTrainee.consent_given);
  const readyChecks = [
    { label: 'Body-tracking model loaded', ok: cameraStatus.modelReady },
    { label: 'Camera on', ok: cameraStatus.cameraOn },
    { label: 'Trainee in view', ok: Boolean(snapshot?.personVisible) },
    { label: 'Shoulder, elbow and wrist visible', ok: Boolean(snapshot?.readyToStart) },
  ];
  const preStepsDone = preCompressionStepsDone(procedureSteps);
  const canStart = phase === 'Ready' && !consentMissing && readyChecks.every(check => check.ok) && (preStepsDone || skipPreSteps);
  const stepIndex = currentStep({ phase, steps: procedureSteps, breathPrompt, aedActive: aed.active });

  // Space: start / stop (ignored while typing or when a control has focus).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.code !== 'Space' || event.repeat || isTypingTarget(event.target)) return;
      if (phaseRef.current === 'Ready' && canStart) {
        event.preventDefault();
        startCountdown();
      } else if (phaseRef.current === 'In Progress') {
        event.preventDefault();
        void finishRef.current('stopped');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [canStart, startCountdown]);

  if (loading) return <div className="page-loading">Loading session...</div>;

  const summary = snapshot?.summary;
  const metrics: SessionMetrics = {
    totalCompressions: phase === 'Ready' || phase === 'Setup' ? 0 : summary?.totalCompressions ?? 0,
    correctCompressions: phase === 'Ready' || phase === 'Setup' ? 0 : summary?.correctCompressions ?? 0,
    unscorableCompressions: phase === 'Ready' || phase === 'Setup' ? 0 : summary?.unscorableCompressions ?? 0,
    accuracyPct: phase === 'Ready' || phase === 'Setup' ? 0 : summary?.accuracyPct ?? 0,
    avgBpm: summary?.avgBpm ?? null,
    currentBpm: phase === 'In Progress' ? snapshot?.currentBpm ?? null : null,
    elbowLockPct: phase === 'Ready' || phase === 'Setup' ? 0 : summary?.elbowLockPct ?? 0,
    elapsedSec,
  };
  if (phase === 'Completed' && summaryData) {
    metrics.totalCompressions = summaryData.summary.totalCompressions;
    metrics.correctCompressions = summaryData.summary.correctCompressions;
    metrics.unscorableCompressions = summaryData.summary.unscorableCompressions;
    metrics.accuracyPct = summaryData.summary.accuracyPct;
    metrics.elbowLockPct = summaryData.summary.elbowLockPct;
    metrics.currentBpm = summaryData.summary.avgBpm;
  }

  const sessionActive = phase === 'Countdown' || phase === 'In Progress';

  return (
    <div className="live-session-page">
      <Banner kind="error" onDismiss={() => setError('')}>{error}</Banner>
      {offlineCopyFrom && (
        <Banner kind="info">
          <strong>Working offline.</strong> The {isTrainee ? 'profile' : 'trainee list'} and settings saved on this computer on {formatDateTime(offlineCopyFrom)} are used.
          Sessions are kept on this computer and upload automatically when the connection returns.
        </Banner>
      )}
      {!isTrainee && settingCorrections.length > 0 && (
        <Banner kind="warning" onDismiss={() => setSettingCorrections([])}>
          Some saved settings are invalid, so defaults are used for this session:
          <ul className="banner-list">{settingCorrections.map(item => <li key={item}>{item}</li>)}</ul>
          An admin can correct them on the <Link to="/settings">Settings</Link> page.
        </Banner>
      )}

      <div className="session-header">
        {isTrainee ? (
          <div className="trainee-selector self-practice-label">
            <span className="form-label">{traineeSessionType === 'actual' ? 'Actual session' : 'Self-practice'}</span>
            <strong>{selectedTrainee?.full_name ?? 'Loading...'}</strong>
            <div className="segmented session-type-switch" role="group" aria-label="Session type">
              <button type="button" aria-pressed={traineeSessionType === 'practice'} disabled={sessionActive} onClick={() => setTraineeSessionType('practice')} title="Practise on your own; recorded as self-practice">
                Practice
              </button>
              <button type="button" aria-pressed={traineeSessionType === 'actual'} disabled={sessionActive} onClick={() => setTraineeSessionType('actual')} title="Recorded as an actual session, like one run by your trainer">
                Actual session
              </button>
            </div>
            <small>
              {traineeSessionType === 'actual'
                ? 'Recorded as an actual session: on My Progress, shown to your trainer and counted with actual sessions.'
                : 'Recorded as self-practice: on My Progress, shown to your trainer and counted with practice sessions.'}
            </small>
          </div>
        ) : (
        <div className="trainee-selector">
          <label className="form-label" htmlFor="trainee-select">Trainee</label>
          <select
            id="trainee-select"
            className="form-select"
            value={selectedTraineeId ?? ''}
            onChange={event => setSelectedTraineeId(event.target.value ? Number(event.target.value) : null)}
            disabled={sessionActive}
          >
            <option value="">Choose a trainee...</option>
            {trainees.map(trainee => (
              <option key={trainee.trainee_id} value={trainee.trainee_id}>
                {trainee.full_name}{trainee.organization ? ` (${trainee.organization})` : ''}{trainee.consent_given ? '' : ' — consent pending'}
              </option>
            ))}
          </select>
        </div>
        )}

        <div className="session-toggles">
          <button
            type="button"
            className="toggle-chip test-mode-chip"
            aria-pressed={testMode}
            onClick={() => setTestMode(!testMode)}
            disabled={sessionActive}
            title="Test mode: no coaching cues, breath prompts, metronome or live figures. Measures what the trainee does without help."
          >
            Test mode
          </button>
          <div className="segmented cue-language" role="group" aria-label="Cue language">
            <button type="button" aria-pressed={cueLanguage === 'en'} onClick={() => setCueLanguage('en')} title="Coaching cues in English">EN</button>
            <button type="button" aria-pressed={cueLanguage === 'fil'} onClick={() => setCueLanguage('fil')} title="Coaching cues in Filipino (Tagalog)">FIL</button>
          </div>
          <button
            type="button"
            className="toggle-chip"
            aria-pressed={metronomeOn}
            onClick={() => setMetronomeOn(!metronomeOn)}
            disabled={testMode}
            title={testMode ? 'Off in test mode' : 'Audible beat to help keep the target cadence'}
          >
            <span className={`metronome-beat ${beat && metronomeOn ? 'on' : ''}`} aria-hidden="true" />
            Metronome {settings.metronome_bpm} BPM
          </button>
          <button
            type="button"
            className="toggle-chip"
            aria-pressed={voiceOn}
            onClick={() => setVoiceOn(!voiceOn)}
            title="Speak the coaching cue aloud"
          >
            {voiceOn ? <VolumeIcon /> : <VolumeOffIcon />} Voice cues
          </button>
          <button
            type="button"
            className="toggle-chip"
            aria-pressed={fingersOn}
            onClick={() => setFingersOn(!fingersOn)}
            title="Track hands and fingers to check hand position (turn off on slow computers)"
          >
            Finger tracking
          </button>
          <span className="session-duration">Duration {formatDuration(durationSec)}</span>
        </div>
      </div>

      {!isTrainee && trainees.length === 0 && (
        <Banner kind="info">No active trainees yet. <Link to="/trainees">Add a trainee</Link> to start a session.</Banner>
      )}
      {consentMissing && (
        <Banner kind="warning">
          {isTrainee
            ? <>Your consent has not been recorded yet. Ask your trainer to record it, then you can practise here.</>
            : <>{selectedTrainee?.full_name} has no recorded consent. Record consent on the <Link to="/trainees">Trainees</Link> page before starting a session.</>}
        </Banner>
      )}

      <div className="live-session-layout">
        <div className="camera-section">
          <div className="camera-stage">
            <CameraView
              enabled={Boolean(selectedTraineeId)}
              pipeline={pipeline}
              config={cameraConfig}
              angleThreshold={settings.angle_threshold}
              showCue={phase === 'In Progress' && displayCue !== null}
              cueOverride={displayCue}
              hideFeedback={testMode && sessionActive}
              onSnapshot={handleSnapshot}
              onStatusChange={setCameraStatus}
            />
            {countdown !== null && (
              <div className="countdown-overlay" aria-live="assertive">
                <div className="countdown-number" key={countdown}>{countdown}</div>
                <div className="countdown-label">Get ready</div>
              </div>
            )}
          </div>

          {phase === 'Ready' && (
            <div className="readiness" aria-live="polite">
              <strong>Before you start</strong>
              <ul>
                {readyChecks.map(check => (
                  <li key={check.label} className={check.ok ? 'ok' : 'pending'}>
                    {check.ok ? <CheckCircleIcon /> : <span aria-hidden="true">○</span>} {check.label}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="session-controls">
            {(phase === 'Setup' || phase === 'Ready') && (
              <button
                type="button"
                className="btn btn-success btn-lg"
                onClick={startCountdown}
                disabled={!canStart}
                style={{ minWidth: 180 }}
              >
                <PlayIcon /> Start compressions
              </button>
            )}
            {phase === 'Ready' && !preStepsDone && !skipPreSteps && (
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setSkipPreSteps(true)} title="Practice compressions only. Steps 1 and 2 will count as not done in the procedure result.">
                Skip to compressions
              </button>
            )}
            {phase === 'Countdown' && (
              <button type="button" className="btn btn-secondary btn-lg" onClick={cancelSession}>
                <CloseIcon /> Cancel Countdown
              </button>
            )}
            {phase === 'In Progress' && (
              <>
                <button type="button" className="btn btn-danger btn-lg" onClick={() => void finishSession('stopped')} style={{ minWidth: 180 }}>
                  <StopIcon /> Stop &amp; Score
                </button>
                <button type="button" className="btn btn-secondary btn-lg" onClick={cancelSession}>
                  <CloseIcon /> Cancel
                </button>
              </>
            )}
            {phase === 'Completed' && (
              <>
                <button type="button" className="btn btn-primary btn-lg" onClick={newSession} style={{ minWidth: 180 }}>
                  <RefreshIcon /> New Session
                </button>
                {summaryData && (
                  <button type="button" className="btn btn-secondary btn-lg" onClick={() => setShowSummary(true)}>
                    View Summary
                  </button>
                )}
              </>
            )}
          </div>

          <div className="keyboard-hint">
            {phase === 'In Progress'
              ? <>Press <kbd>Space</kbd> to stop and score</>
              : phase === 'Ready'
                ? (preStepsDone || skipPreSteps
                  ? <>Press <kbd>Space</kbd> to start when all checks are green</>
                  : <>Complete steps 1 and 2 below, then start compressions</>)
                : null}
          </div>

          {phase !== 'Setup' && (
            <CprStepper
              phase={phase}
              current={stepIndex}
              steps={procedureSteps}
              onToggle={(key, value) => setProcedureSteps(steps => tickInOrder(steps, key, value))}
              mode={cprMode}
              victim={victim}
              onVictimChange={setVictim}
              rescuers={rescuers}
              onRescuersChange={value => setRescuerChoice(value === 2 ? '2' : '1')}
              onModeChange={mode => {
                setBreathsMode(mode === 'breaths');
                const total = snapshotRef.current?.summary.totalCompressions ?? 0;
                const restarted = restartCycle(cycleRef.current, total, performance.now());
                cycleRef.current = restarted;
                setCycle(restarted);
              }}
              cycle={{
                perCycle,
                inCycle: compressionsInCycle(cycle, phase === 'In Progress' ? snapshot?.summary.totalCompressions ?? 0 : 0, perCycle),
                completed: cycle.completedCycles,
                skipped: cycle.skippedBreaths,
                prompt: breathOverdue ? 'overdue' : breathPrompt ? 'breaths' : 'none',
              }}
              aed={aed}
              onAedStart={startAed}
              onAedNext={nextAedStep}
              onAedOutcome={finishAed}
              hands={snapshot?.hands ?? null}
              fingersOn={fingersOn}
              remainingSec={Math.max(0, durationSec - elapsedSec)}
            />
          )}
        </div>

        <div className="feedback-section">
          {testMode && sessionActive ? (
            <div className="card test-mode-panel" aria-live="polite">
              <div className="card-body">
                <strong>Test mode</strong>
                <p>Live figures, coaching cues and breath prompts are hidden so the trainee works without help.</p>
                <div className="test-mode-timer">{formatDuration(Math.max(0, durationSec - elapsedSec))}</div>
                <p className="form-help">Results appear when the session ends.</p>
              </div>
            </div>
          ) : (
          <FeedbackOverlay
            metrics={metrics}
            phase={phase}
            durationSec={durationSec}
            targets={{
              bpmMin: settings.bpm_min,
              bpmMax: settings.bpm_max,
              angleThreshold: settings.angle_threshold,
              passMark: settings.pass_mark_pct,
            }}
          />
          )}
        </div>
      </div>

      {showSummary && summaryData && (
        <Modal
          title="Session Complete"
          subtitle={summaryData.traineeName}
          size="lg"
          onClose={() => setShowSummary(false)}
          actions={
            <>
              <button type="button" className="btn btn-secondary" onClick={() => navigate(isTrainee ? '/my-progress' : '/history')}>
                <HistoryIcon /> {isTrainee ? 'My Progress' : 'View History'}
              </button>
              <button type="button" className="btn btn-primary" onClick={newSession} autoFocus>
                <RefreshIcon /> New Session
              </button>
            </>
          }
        >
          {saveState?.kind === 'saving' && <Banner kind="info">Saving session...</Banner>}
          {saveState?.kind === 'saved' && (
            <Banner kind="success">
              {isTrainee
                ? `${traineeSessionType === 'actual' ? 'Actual session' : 'Practice session'} saved. It is on My Progress, and visible to your trainer.`
                : 'Session saved to History.'}
            </Banner>
          )}
          {saveState?.kind === 'queued' && <Banner kind="success">{saveState.message}</Banner>}
          {saveState?.kind === 'rejected' && <Banner kind="error">{saveState.message}</Banner>}
          {saveState?.kind === 'invalid' && <Banner kind="warning">{saveState.message}</Banner>}
          <SessionSummary data={summaryData} bpmMin={settings.bpm_min} bpmMax={settings.bpm_max} />
          {!isTrainee && savedSessionId !== null && <ObservationForm key={savedSessionId} sessionId={savedSessionId} />}
          {!isTrainee && saveState?.kind === 'queued' && (
            <p className="form-help mt-3">The trainer observation can be added in Session History once this session has uploaded.</p>
          )}
        </Modal>
      )}
    </div>
  );
}

export default LiveSessionPage;
