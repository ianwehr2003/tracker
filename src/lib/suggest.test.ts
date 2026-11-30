import { describe, expect, it } from 'vitest';
import { habitsSummary, planFor, runPlan, suggestToday, trainingHabits, workoutType } from './suggest';
import type { Workout } from './types';
import { buildExerciseMap } from './workouts';

const map = buildExerciseMap([]);
const D = '2026-11-30';
const w = (date: string, ids: string[], extra: Partial<Workout> = {}): Workout => ({
  id: date + ids.join(),
  date,
  exercises: ids.map((exerciseId) => ({ exerciseId, sets: [{ value: 10 }] })),
  ...extra,
});

describe('workout type inference', () => {
  it('recognises old workouts by their muscles', () => {
    expect(workoutType(w(D, ['pushup', 'inverted-row']), map)).toBe('upper');
    expect(workoutType(w(D, ['squat', 'calf-raise']), map)).toBe('legs');
    expect(workoutType(w(D, ['pushup', 'squat']), map)).toBe('full');
    expect(workoutType(w(D, ['pushup', 'chair-dip']), map)).toBe('push');
    expect(workoutType(w(D, [], { run: { minutes: 20 } }), map)).toBe('run');
  });
});

describe('suggest today', () => {
  it('first time → full body', () => {
    expect(suggestToday([], map, D).choice).toBe('full');
  });
  it('after upper yesterday → legs', () => {
    const s = suggestToday([w('2026-11-29', ['pushup', 'inverted-row'], { type: 'upper' })], map, D);
    expect(s.choice).toBe('legs');
    expect(s.reason).toMatch(/upper body \(yesterday\)/);
  });
  it('after legs yesterday → upper', () => {
    expect(suggestToday([w('2026-11-29', ['squat'], { type: 'legs' })], map, D).choice).toBe('upper');
  });
  it('after push → pull for advanced users, legs for beginners', () => {
    const hist = [w('2026-11-29', ['pushup', 'chair-dip'], { type: 'push' })];
    expect(suggestToday(hist, map, D, true).choice).toBe('pull');
    expect(suggestToday(hist, map, D, false).choice).toBe('legs');
  });
  it('after full body yesterday → easy run', () => {
    expect(suggestToday([w('2026-11-29', ['pushup', 'squat'], { type: 'full' })], map, D).choice).toBe('run');
  });
  it('already trained today → rest', () => {
    expect(suggestToday([w(D, ['squat'])], map, D).choice).toBe('rest');
  });
  it('3 days in a row → rest', () => {
    const hist = [w('2026-11-27', ['squat']), w('2026-11-28', ['pushup']), w('2026-11-29', [], { run: { minutes: 20 } })];
    expect(suggestToday(hist, map, D).choice).toBe('rest');
  });
  it('long break → full body', () => {
    expect(suggestToday([w('2026-11-20', ['pushup'], { type: 'upper' })], map, D).choice).toBe('full');
  });
});

describe('plans', () => {
  it('builds a plan for each choice', () => {
    for (const c of ['full', 'upper', 'legs', 'push', 'pull', 'core', 'surprise'] as const) {
      const p = planFor(c, [], map, D)!;
      expect(p.items.length).toBeGreaterThan(2);
      expect(p.items.every((i) => map.has(i.exerciseId))).toBe(true);
    }
    expect(planFor('rest', [], map, D)).toBeUndefined();
  });
  it('full body alternates A / B', () => {
    const a = planFor('full', [], map, D)!;
    expect(a.dayId).toBe('A');
    const b = planFor('full', [w('2026-11-28', ['pushup'], { programId: a.programId, dayId: 'A' })], map, D)!;
    expect(b.dayId).toBe('B');
  });
  it('legs plan only uses leg muscles', () => {
    const p = planFor('legs', [], map, D)!;
    expect(p.items.every((i) => map.get(i.exerciseId)!.muscles.some((m) => ['quads', 'glutes', 'hamstrings', 'calves'].includes(m)))).toBe(true);
  });
});

describe('running', () => {
  const run = (date: string, minutes: number, kind?: 'easy' | 'intervals') => w(date, [], { type: 'run', run: { minutes, kind } });
  it('starts easy and builds ~10% per run up to 40 min', () => {
    expect(runPlan([]).minutes).toBe(20);
    expect(runPlan([run('2026-11-29', 20)]).minutes).toBe(25);
    expect(runPlan([run('2026-11-01', 40), run('2026-11-02', 40), run('2026-11-03', 40), run('2026-11-04', 40)]).minutes).toBe(40);
  });
  it('every third run is intervals', () => {
    expect(runPlan([run('2026-11-28', 20), run('2026-11-29', 25)]).kind).toBe('intervals');
  });
});

describe('habits', () => {
  // Mondays legs, Wednesdays upper, for 3 weeks (Nov 30 2026 is a Monday).
  const legsDay = (d: string) => w(d, ['bulgarian-split-squat', 'glute-bridge', 'calf-raise'], { type: 'legs' });
  const upperDay = (d: string) => w(d, ['pushup', 'inverted-row'], { type: 'upper' });
  const hist = [legsDay('2026-11-09'), upperDay('2026-11-11'), legsDay('2026-11-16'), upperDay('2026-11-18'), legsDay('2026-11-23'), upperDay('2026-11-25'), upperDay('2026-11-28')];

  it('learns your weekday routine and favourites', () => {
    const h = trainingHabits(hist, map, D);
    expect(h.byWeekday[1]).toBe('legs');
    expect(h.byWeekday[3]).toBe('upper');
    expect(h.favourites[0].type).toBe('upper');
    expect(habitsSummary(h)).toMatch(/Mondays: leg day/);
  });

  it('suggests your Monday leg day', () => {
    const s = suggestToday(hist, map, D);
    expect(s.choice).toBe('legs');
    expect(s.reason).toMatch(/usually do leg day on Mondays/);
  });

  it('builds "your usual" plan from your exercises', () => {
    const p = planFor('legs', hist, map, D)!;
    expect(p.usual).toBe(true);
    expect(p.items.map((i) => i.exerciseId)).toEqual(['bulgarian-split-squat', 'glute-bridge', 'calf-raise']);
    expect(planFor('legs', hist, map, D, 1, true)!.usual).toBeUndefined();
  });

  it('keeps suggesting a push/pull split if that is what you do', () => {
    const split = [
      w('2026-11-16', ['pushup'], { type: 'push' }),
      w('2026-11-18', ['inverted-row'], { type: 'pull' }),
      w('2026-11-23', ['pushup'], { type: 'push' }),
      w('2026-11-25', ['inverted-row'], { type: 'pull' }),
      w('2026-11-29', ['pushup', 'chair-dip'], { type: 'push' }),
    ];
    expect(suggestToday(split, map, D).choice).toBe('pull');
  });

  it("doesn't push running on someone who never runs", () => {
    const fulls = ['2026-11-20', '2026-11-23', '2026-11-26', '2026-11-29'].map((d) => w(d, ['pushup', 'squat'], { type: 'full' }));
    expect(suggestToday(fulls, map, D).choice).not.toBe('run');
  });

  it('suggests rest when your usual weekly sessions are done', () => {
    const many = ['2026-11-03', '2026-11-05', '2026-11-07', '2026-11-10', '2026-11-12', '2026-11-14', '2026-11-24', '2026-11-26', '2026-11-28'].map((d) =>
      w(d, ['pushup', 'squat'], { type: 'full' }),
    );
    // Dec 4 (Fri): this week Mon/Wed/… — add Mon & Wed & Thu of the same week
    const week = [...many, w('2026-11-30', ['squat'], { type: 'legs' }), w('2026-12-02', ['pushup'], { type: 'upper' }), w('2026-12-03', ['plank'], { type: 'core' })];
    expect(suggestToday(week, map, '2026-12-05').choice).toBe('rest');
  });
});
