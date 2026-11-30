import { PROGRAMS } from '../data/programs';
import { addDays, daysBetween, parseISODate, startOfWeek } from './dates';
import type { ISODate, MuscleGroup, PlannedExercise, Workout, WorkoutType } from './types';
import { generateSession, musclesWorked, recommendExercise, recovery, sortWorkouts, type ExerciseMap, type Recommendation } from './workouts';

// ---------- The choices on "What are we doing today?" ----------

export type Choice = Exclude<WorkoutType, 'mixed'> | 'rest' | 'surprise';

export interface ChoiceInfo {
  id: Choice;
  label: string;
  emoji: string;
  blurb: string;
  /** Shown under "More options" (splits for when you train 4+ times a week). */
  advanced?: boolean;
  muscles: MuscleGroup[];
}

export const CHOICES: ChoiceInfo[] = [
  { id: 'full', label: 'Full body', emoji: '🏋️', blurb: 'A bit of everything', muscles: ['chest', 'back', 'quads', 'glutes', 'core'] },
  { id: 'upper', label: 'Upper body', emoji: '💪', blurb: 'Chest, back, shoulders, arms', muscles: ['chest', 'back', 'shoulders', 'triceps', 'biceps'] },
  { id: 'legs', label: 'Leg day', emoji: '🦵', blurb: 'Quads, glutes, calves', muscles: ['quads', 'glutes', 'hamstrings', 'calves'] },
  { id: 'run', label: 'Running', emoji: '🏃', blurb: 'Cardio for heart & recovery', muscles: [] },
  { id: 'push', label: 'Push', emoji: '🫸', blurb: 'Chest, shoulders, triceps', advanced: true, muscles: ['chest', 'shoulders', 'triceps'] },
  { id: 'pull', label: 'Pull', emoji: '🧗', blurb: 'Back & biceps', advanced: true, muscles: ['back', 'biceps'] },
  { id: 'core', label: 'Core & abs', emoji: '🔥', blurb: 'Short, any day', advanced: true, muscles: ['core'] },
  { id: 'surprise', label: 'Surprise me', emoji: '🎲', blurb: 'Fresh mix of rested muscles', muscles: [] },
  { id: 'rest', label: 'Rest day', emoji: '😴', blurb: 'Muscles grow while resting', muscles: [] },
];

export const choiceInfo = (id: Choice | WorkoutType | undefined) => CHOICES.find((c) => c.id === id);

const ex = (exerciseId: string, sets: number, min: number, max: number): PlannedExercise => ({ exerciseId, sets, min, max });

/** Exercise templates. Exercise ids are the *base* of a progression chain; recommendExercise moves you up as you get stronger. */
const TEMPLATES: Record<'upper' | 'legs' | 'push' | 'pull' | 'core', PlannedExercise[]> = {
  upper: [ex('pushup', 4, 6, 15), ex('inverted-row', 4, 6, 12), ex('pike-pushup', 3, 5, 12), ex('towel-row', 3, 8, 15), ex('chair-dip', 3, 6, 15)],
  legs: [ex('squat', 4, 12, 25), ex('split-squat', 3, 8, 15), ex('glute-bridge', 3, 10, 20), ex('calf-raise', 3, 15, 25), ex('wall-sit', 2, 30, 60)],
  push: [ex('pushup', 4, 6, 15), ex('pike-pushup', 3, 5, 12), ex('chair-dip', 3, 6, 15), ex('diamond-pushup', 3, 5, 12)],
  pull: [ex('inverted-row', 4, 6, 12), ex('towel-row', 3, 8, 15), ex('reverse-snow-angel', 3, 10, 15), ex('superman', 3, 10, 15)],
  core: [ex('plank', 3, 30, 60), ex('leg-raise', 3, 8, 15), ex('side-plank', 2, 20, 45), ex('hollow-hold', 3, 15, 40)],
};

/** Full body alternates between the two days of the Full Body program (A / B). */
function nextFullDay(workouts: Workout[]) {
  const days = PROGRAMS[0].days;
  const last = sortWorkouts(workouts).find((w) => w.programId === PROGRAMS[0].id && w.dayId);
  const idx = last ? days.findIndex((d) => d.id === last.dayId) : -1;
  return days[(idx + 1) % days.length];
}

export interface SessionPlan {
  type: WorkoutType;
  title: string;
  items: Recommendation[];
  programId?: string;
  dayId?: string;
  /** Built from the exercises you usually do for this type. */
  usual?: boolean;
}

/** Rep range to progress in when an exercise isn't in the standard template. */
function defaultRange(exerciseId: string, map: ExerciseMap): [number, number] {
  for (const plan of Object.values(TEMPLATES)) {
    const p = plan.find((x) => x.exerciseId === exerciseId);
    if (p) return [p.min, p.max];
  }
  const e = map.get(exerciseId);
  return e?.kind === 'time' ? [20, 60] : e?.perSide ? [6, 15] : [8, 20];
}

/** Your own version of a session type: your most-done exercises, with your usual number of sets. */
export function usualPlan(choice: Choice, workouts: Workout[], map: ExerciseMap, date: ISODate): SessionPlan | undefined {
  if (choice === 'run' || choice === 'rest' || choice === 'surprise') return undefined;
  const h = trainingHabits(workouts, map, date);
  if ((h.sessionsByType[choice] ?? 0) < 2) return undefined;
  const top = (h.usualExercises[choice] ?? []).filter((e) => map.has(e.exerciseId) && e.count >= 2).slice(0, 6);
  if (top.length < 2) return undefined;
  const items = top.map((e) => {
    const [min, max] = defaultRange(e.exerciseId, map);
    return recommendExercise({ exerciseId: e.exerciseId, sets: Math.max(2, e.sets), min, max }, workouts, map);
  });
  return { type: choice, title: `Your usual ${choiceInfo(choice)!.label.toLowerCase()}`, items, usual: true };
}

export function planFor(choice: Choice, workouts: Workout[], map: ExerciseMap, date: ISODate, seed = 1, standard = false): SessionPlan | undefined {
  if (!standard) {
    const mine = usualPlan(choice, workouts, map, date);
    if (mine) return mine;
  }
  const hasBar = workouts.some((w) => w.exercises.some((e) => map.get(e.exerciseId)?.equipment === 'bar'));
  const recs = (plan: PlannedExercise[]) => plan.map((p) => recommendExercise(p, workouts, map));

  switch (choice) {
    case 'full': {
      const day = nextFullDay(workouts);
      return { type: 'full', title: `Full body (${day.id})`, items: recs(day.exercises), programId: PROGRAMS[0].id, dayId: day.id };
    }
    case 'upper':
    case 'legs':
    case 'push':
    case 'pull':
    case 'core': {
      let plan = TEMPLATES[choice];
      // If you've used a pull-up bar before, use it for pulling.
      if (hasBar && (choice === 'pull' || choice === 'upper')) plan = plan.map((p) => (p.exerciseId === 'towel-row' ? ex('chinup', p.sets, 3, 10) : p));
      return { type: choice, title: choiceInfo(choice)!.label, items: recs(plan) };
    }
    case 'surprise':
      return { type: 'mixed', title: 'Surprise workout', items: generateSession(workouts, map, date, seed) };
    default:
      return undefined;
  }
}

// ---------- What did you do last time? ----------

/** Work out the type of an older workout from the muscles it hit. */
export function workoutType(w: Workout, map: ExerciseMap): WorkoutType {
  if (w.type) return w.type;
  if (w.run) return 'run';
  const m = musclesWorked(w, map);
  const has = (...g: MuscleGroup[]) => g.some((x) => m.has(x));
  const push = has('chest', 'shoulders', 'triceps');
  const pull = has('back', 'biceps');
  const legs = has('quads', 'glutes', 'hamstrings', 'calves');
  if (legs && (push || pull)) return 'full';
  if (legs) return 'legs';
  if (push && pull) return 'upper';
  if (push) return 'push';
  if (pull) return 'pull';
  if (has('core')) return 'core';
  return 'mixed';
}


// ---------- Your habits ----------

const WEEKDAYS = ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays'];

export interface Habits {
  /** Sessions in the last 8 weeks. */
  total: number;
  /** Average training days per week (over the weeks since you started, max 8). */
  perWeek: number;
  /** Types you do, most frequent first. */
  favourites: { type: WorkoutType; count: number }[];
  /** You do push and pull days → keep suggesting the split. */
  usesSplit: boolean;
  runs: number;
  /** weekday (0 = Sunday) → the type you usually do that day (seen at least twice). */
  byWeekday: Partial<Record<number, WorkoutType>>;
  /** Your most-used exercises per type, with your usual number of sets. */
  usualExercises: Partial<Record<WorkoutType, { exerciseId: string; count: number; sets: number }[]>>;
  /** Sessions per type, to know if there's enough history for a "usual" plan. */
  sessionsByType: Partial<Record<WorkoutType, number>>;
}

export function trainingHabits(workouts: Workout[], map: ExerciseMap, date: ISODate): Habits {
  const from = addDays(date, -56);
  const recent = workouts.filter((w) => w.date > from && w.date <= date);
  const counts = new Map<WorkoutType, number>();
  const weekday = new Map<number, Map<WorkoutType, number>>();
  const exCount = new Map<WorkoutType, Map<string, { count: number; sets: number[] }>>();

  for (const w of recent) {
    const t = workoutType(w, map);
    counts.set(t, (counts.get(t) ?? 0) + 1);
    const wd = parseISODate(w.date).getDay();
    const m = weekday.get(wd) ?? new Map<WorkoutType, number>();
    m.set(t, (m.get(t) ?? 0) + 1);
    weekday.set(wd, m);
    const em = exCount.get(t) ?? new Map();
    for (const e of w.exercises) {
      if (!e.sets.length) continue;
      const cur = em.get(e.exerciseId) ?? { count: 0, sets: [] };
      cur.count++;
      cur.sets.push(e.sets.length);
      em.set(e.exerciseId, cur);
    }
    exCount.set(t, em);
  }

  const byWeekday: Habits['byWeekday'] = {};
  for (const [wd, m] of weekday) {
    const [top] = [...m.entries()].sort((a, b) => b[1] - a[1]);
    if (top && top[1] >= 2 && top[0] !== 'mixed') byWeekday[wd] = top[0];
  }

  const usualExercises: Habits['usualExercises'] = {};
  for (const [t, em] of exCount) {
    usualExercises[t] = [...em.entries()]
      .map(([exerciseId, v]) => ({ exerciseId, count: v.count, sets: [...v.sets].sort((a, b) => a - b)[Math.floor(v.sets.length / 2)] }))
      .sort((a, b) => b.count - a.count);
  }

  const first = recent.length ? recent.map((w) => w.date).sort()[0] : date;
  const weeks = Math.min(8, Math.max(1, Math.ceil((daysBetween(first, date) + 1) / 7)));
  const trainingDays = new Set(recent.map((w) => w.date)).size;

  return {
    total: recent.length,
    perWeek: trainingDays / weeks,
    favourites: [...counts.entries()].map(([type, count]) => ({ type, count })).sort((a, b) => b.count - a.count),
    usesSplit: (counts.get('push') ?? 0) >= 2 && (counts.get('pull') ?? 0) >= 2,
    runs: counts.get('run') ?? 0,
    byWeekday,
    usualExercises,
    sessionsByType: Object.fromEntries(counts),
  };
}

/** One line describing your habits, e.g. "~3×/week · mostly upper body & leg day · Mondays: leg day". */
export function habitsSummary(h: Habits): string | undefined {
  if (h.total < 3) return undefined;
  const parts = [`~${Math.round(h.perWeek * 10) / 10}×/week`];
  const fav = h.favourites.filter((f) => f.type !== 'mixed').slice(0, 2).map((f) => choiceInfo(f.type)?.label.toLowerCase());
  if (fav.length) parts.push(`mostly ${fav.join(' & ')}`);
  const wd = Object.entries(h.byWeekday).map(([d, t]) => `${WEEKDAYS[Number(d)]}: ${choiceInfo(t)?.label.toLowerCase()}`);
  if (wd.length) parts.push(wd.slice(0, 2).join(', '));
  return parts.join(' · ');
}

export interface Suggestion {
  choice: Choice;
  reason: string;
  /** The last session, for "Last time: …". */
  last?: { type: WorkoutType; date: ISODate; daysAgo: number };
}

/** What naturally comes next after each kind of session. */
const NEXT: Record<WorkoutType, Choice[]> = {
  upper: ['legs', 'run', 'core'],
  legs: ['upper', 'run', 'core'],
  push: ['pull', 'legs'],
  pull: ['legs', 'push'],
  full: ['run', 'core', 'full'],
  run: ['upper', 'full', 'legs'],
  core: ['full', 'upper', 'legs'],
  mixed: ['full', 'upper', 'legs'],
};

const DAY_WORDS = (n: number) => (n === 0 ? 'today' : n === 1 ? 'yesterday' : `${n} days ago`);

/**
 * Suggest today's session from your history:
 *  - already trained today, or 3 days in a row → rest
 *  - otherwise the natural "next" after your last session, as long as its muscles had 48 h to recover
 *  - after 2+ days off, a full-body session is usually the best restart
 */
export function suggestToday(workouts: Workout[], map: ExerciseMap, date: ISODate, advanced = false): Suggestion {
  const past = sortWorkouts(workouts.filter((w) => w.date <= date));
  const lastW = past[0];
  if (!lastW) return { choice: 'full', reason: 'First workout! Full body is the best way to start.' };

  const habits = trainingHabits(workouts, map, date);
  const split = advanced || habits.usesSplit;
  const lastType = workoutType(lastW, map);
  const daysAgo = daysBetween(lastW.date, date);
  const last = { type: lastType, date: lastW.date, daysAgo };
  const lastLabel = choiceInfo(lastType)?.label ?? 'Workout';

  if (daysAgo === 0) {
    const todays = [...new Set(past.filter((w) => w.date === date).map((w) => choiceInfo(workoutType(w, map))?.label.toLowerCase() ?? 'a workout'))];
    return { choice: 'rest', reason: `You already did ${todays.join(' + ')} today. Eat well and recover!`, last };
  }

  const trainedDays = new Set(past.map((w) => w.date));
  if ([1, 2, 3].every((d) => trainedDays.has(addDays(date, -d)))) {
    return { choice: 'rest', reason: 'You trained 3 days in a row. A rest day now helps your muscles grow.', last };
  }

  // Your usual weekly rhythm (needs a few weeks of history).
  const thisWeek = new Set(past.filter((w) => w.date >= startOfWeek(date)).map((w) => w.date)).size;
  const usual = Math.max(3, Math.round(habits.perWeek));
  if (habits.total >= 6 && thisWeek >= usual) {
    return { choice: 'rest', reason: `You usually train ~${usual}× a week and you've done ${thisWeek} already. Enjoy the rest!`, last };
  }

  const rec = new Map(recovery(workouts, map, date).map((r) => [r.muscle, r]));
  const rested = (c: Choice) => (choiceInfo(c)?.muscles ?? []).every((m) => rec.get(m)?.recovered !== false);

  // Your weekday routine, e.g. "you usually do legs on Mondays".
  const routine = habits.byWeekday[parseISODate(date).getDay()];
  if (routine && routine !== lastType && rested(routine as Choice) && (split || !choiceInfo(routine)?.advanced)) {
    return { choice: routine as Choice, reason: `You usually do ${choiceInfo(routine)?.label.toLowerCase()} on ${WEEKDAYS[parseISODate(date).getDay()]}, and those muscles are rested.`, last };
  }

  if (daysAgo >= 3) {
    return { choice: 'full', reason: `Last workout was ${DAY_WORDS(daysAgo)} (${lastLabel.toLowerCase()}). Full body is a good restart.`, last };
  }

  // Natural next steps after the last session, then favour what you actually like doing.
  const done = (c: Choice) => habits.sessionsByType[c as WorkoutType] ?? 0;
  const neverRuns = habits.total >= 4 && habits.runs === 0;
  const options = NEXT[lastType]
    .filter((c) => split || !choiceInfo(c)?.advanced)
    .filter((c) => !(c === 'run' && neverRuns))
    .map((c, i) => ({ c, score: (rested(c) ? 100 : 0) + done(c) * 2 - i * 3 }))
    .sort((a, b) => b.score - a.score);
  const pick = options.find((o) => rested(o.c))?.c ?? 'core';

  const why: Partial<Record<Choice, string>> = {
    legs: 'your legs are rested',
    upper: 'your upper body is rested',
    run: 'an easy run helps recovery',
    core: 'core works on any day',
    pull: 'pull balances the push',
    push: 'your chest and shoulders are rested',
    full: 'everything has recovered',
  };
  const fav = done(pick) >= 3 ? ` One of your regulars!` : '';
  return { choice: pick, reason: `Last time: ${lastLabel.toLowerCase()} (${DAY_WORDS(daysAgo)}), so ${why[pick] ?? 'it’s a good mix'}.${fav}`, last };
}

// ---------- Running ----------

export interface RunPlan {
  kind: 'easy' | 'intervals' | 'long';
  minutes: number;
  title: string;
  how: string;
  last?: { date: ISODate; minutes: number; distanceKm?: number };
}

export function paceText(minutes: number, km?: number): string {
  if (!km) return '';
  const p = minutes / km;
  const mm = Math.floor(p);
  const ss = Math.round((p - mm) * 60);
  return `${mm}:${String(ss === 60 ? 0 : ss).padStart(2, '0')} /km`;
}

/**
 * Simple running progression that won't eat into a bulk: start at 20 min easy,
 * add ~10% per run up to 40 min, and make every third run intervals.
 */
export function runPlan(workouts: Workout[]): RunPlan {
  const runs = sortWorkouts(workouts).filter((w) => w.run);
  const lastRun = runs[0]?.run;
  const last = lastRun ? { date: runs[0].date, minutes: lastRun.minutes, distanceKm: lastRun.distanceKm } : undefined;
  if (!lastRun) {
    return { kind: 'easy', minutes: 20, title: 'Easy 20 min', how: 'Run slowly enough to hold a conversation. Walk breaks are fine.', last };
  }
  if (runs.length % 3 === 2) {
    return { kind: 'intervals', minutes: 24, title: 'Intervals 6 × (1 min fast + 2 min easy)', how: '5 min easy warm-up, then 6 rounds of 1 min fast / 2 min easy jog, 3 min cool-down.', last };
  }
  const easyRuns = runs.filter((w) => w.run!.kind !== 'intervals');
  const base = easyRuns[0]?.run?.minutes ?? lastRun.minutes;
  const minutes = Math.min(40, Math.max(20, Math.ceil((base * 1.1) / 5) * 5));
  return {
    kind: minutes >= 35 ? 'long' : 'easy',
    minutes,
    title: `${minutes >= 35 ? 'Long easy' : 'Easy'} ${minutes} min`,
    how: 'Conversational pace. Keep it easy, the goal is a healthy heart, not burning your bulk calories.',
    last,
  };
}

/** Rough running energy use: ~1 kcal per kg per km (or ~8 kcal/min if no distance). */
export function runKcal(run: { minutes: number; distanceKm?: number }, weightKg = 70): number {
  return Math.round(run.distanceKm ? run.distanceKm * weightKg : run.minutes * 8);
}
