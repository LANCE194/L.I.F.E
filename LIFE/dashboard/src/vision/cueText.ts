/**
 * Coaching cue and step-prompt wording in English or Filipino (on screen and spoken).
 * The cue logic (coach.ts) is language-neutral: it picks a cue kind; this module words it.
 */

import type { CueKind } from './coach';

export type CueLanguage = 'en' | 'fil';
export const CUE_LANGUAGES: readonly CueLanguage[] = ['en', 'fil'];

const CUE_TEXT: Record<CueLanguage, Record<CueKind, string>> = {
  en: {
    position: 'Step into view of the camera',
    arm: 'Turn so your arm is visible',
    begin: 'Start compressions',
    resume: 'Resume compressions — keep pauses short',
    elbows: 'Lock your elbows',
    faster: 'Push faster',
    slower: 'Slow down',
    good: 'Good — keep going',
  },
  fil: {
    position: 'Pumuwesto sa harap ng camera',
    arm: 'Pumihit para makita ang braso mo',
    begin: 'Simulan ang pagdiin sa dibdib',
    resume: 'Ituloy ang pagdiin — huwag tumigil nang matagal',
    elbows: 'Ituwid ang mga siko',
    faster: 'Bilisan pa',
    slower: 'Bagalan nang kaunti',
    good: 'Magaling — ituloy lang',
  },
};

type PromptKey = 'resumeCpr' | 'giveBreathsNow' | 'resumeCompressions' | 'breathsDue' | 'aedStep' | 'aedFollow';

const PROMPTS: Record<CueLanguage, Record<PromptKey, (value?: string | number) => string>> = {
  en: {
    resumeCpr: () => 'Resume CPR now',
    giveBreathsNow: () => 'Stop — give 2 breaths now',
    resumeCompressions: () => 'Resume compressions now',
    breathsDue: count => `${count} done: give 2 breaths`,
    aedStep: step => `AED: ${step}`,
    aedFollow: () => 'AED: follow the voice prompt (shock or no shock)',
  },
  fil: {
    resumeCpr: () => 'Ituloy na ang CPR',
    giveBreathsNow: () => 'Tigil — magbigay ng 2 hininga ngayon',
    resumeCompressions: () => 'Ituloy na ang pagdiin',
    breathsDue: count => `Tapos ang ${count}: magbigay ng 2 hininga`,
    aedStep: step => `AED: ${step}`,
    aedFollow: () => 'AED: sundin ang boses ng makina (shock o walang shock)',
  },
};

/** AED steps (cpr/flow.ts AED_STEPS order) in Filipino. */
const AED_STEPS_FIL = [
  'Buksan ang AED',
  'Alisin ang damit sa dibdib at idikit ang mga pad',
  'Lumayo habang sinusuri ng AED ang tibok ng puso',
];

export function cueText(kind: CueKind, language: CueLanguage): string {
  return CUE_TEXT[language][kind];
}

export function promptText(key: PromptKey, language: CueLanguage, value?: string | number): string {
  return PROMPTS[language][key](value);
}

export function aedStepText(index: number, english: string, language: CueLanguage): string {
  return language === 'fil' ? AED_STEPS_FIL[index] ?? english : english;
}

/** BCP-47 tag for speech, and the best installed voice for it (falls back to the default voice). */
export function speechLanguage(language: CueLanguage): string {
  return language === 'fil' ? 'fil-PH' : 'en-US';
}

export function pickVoice(language: CueLanguage): SpeechSynthesisVoice | null {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return null;
  const voices = window.speechSynthesis.getVoices();
  const prefixes = language === 'fil' ? ['fil', 'tl'] : ['en'];
  return voices.find(voice => prefixes.some(prefix => voice.lang.toLowerCase().startsWith(prefix))) ?? null;
}
