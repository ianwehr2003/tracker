import { useMemo, useState } from 'react';
import { RestTimer } from '../components/RestTimer';
import { Card, Empty, NumberField } from '../components/ui';
import { PROGRAMS } from '../data/programs';
import { daysBetween, relativeDay } from '../lib/dates';
import { uid } from '../lib/id';
import { parseQuickLog, type ParseResult } from '../lib/parse';
import { useStore } from '../lib/store';
import {
  CHOICES,
  choiceInfo,
  habitsSummary,
  paceText,
  planFor,
  runKcal,
  runPlan,
  suggestToday,
  trainingHabits,
  usualPlan,
  workoutType,
  type Choice,
  type SessionPlan,
} from '../lib/suggest';
import { MUSCLE_GROUPS, type ActiveSession, type Exercise, type MuscleGroup, type RunLog, type Workout } from '../lib/types';
import { newRecords, recovery, sortWorkouts, stepFor, unitFor, type Recommendation } from '../lib/workouts';

export function TrainPage() {
  const { state } = useStore();
  return state.activeSession ? <SessionView session={state.activeSession} /> : <TrainHome />;
}

function useStartSession() {
  const { update, date } = useStore();
  return (plan: SessionPlan) =>
    update((s) => ({
      ...s,
      activeSession: {
        title: plan.title,
        type: plan.type,
        date,
        programId: plan.programId,
        dayId: plan.dayId,
        startedAt: Date.now(),
        items: plan.items.map((r) => ({
          exerciseId: r.exerciseId,
          target: r.target,
          note: r.note,
          sets: Array.from({ length: r.sets }, () => ({ value: r.target, done: false })),
        })),
      },
    }));
}

function TrainHome() {
  const { state, update, exercises, date } = useStore();
  const [choice, setChoice] = useState<Choice | null>(null);
  const rec = useMemo(() => recovery(state.workouts, exercises, date), [state.workouts, exercises, date]);
  const history = useMemo(() => sortWorkouts(state.workouts).slice(0, 15), [state.workouts]);

  const back = () => {
    setChoice(null);
    window.scrollTo(0, 0);
  };

  return (
    <div className="stack">
      {choice === null && <TodayQuestion onPick={setChoice} />}
      {choice === 'run' && <RunCard onBack={back} />}
      {choice === 'rest' && <RestCard onBack={back} />}
      {choice !== null && choice !== 'run' && choice !== 'rest' && <PlanCard choice={choice} onBack={back} />}

      <QuickLog />

      <Card title="Muscle recovery">
        <div className="muscles">
          {rec.map((r) => (
            <span key={r.muscle} className={`muscle ${r.days === undefined ? 'never' : r.recovered ? 'ready' : 'tired'}`} title={r.lastDate}>
              {r.muscle}
              <small>{r.days === undefined ? '—' : r.days === 0 ? 'today' : `${r.days}d`}</small>
            </span>
          ))}
        </div>
        <p className="hint">Green = ready (48 h+). Amber = trained in the last 2 days.</p>
      </Card>

      <Card title="History">
        {!history.length && <Empty>No workouts yet. Pick one above or quick-log what you did.</Empty>}
        <ul className="list">
          {history.map((w) => (
            <HistoryItem key={w.id} w={w} exercises={exercises} onDelete={() => update((s) => ({ ...s, workouts: s.workouts.filter((x) => x.id !== w.id) }))} />
          ))}
        </ul>
      </Card>
    </div>
  );
}

/** "What are we doing today?" — choice tiles with a suggestion based on your last sessions and habits. */
function TodayQuestion({ onPick }: { onPick: (c: Choice) => void }) {
  const { state, update, exercises, date } = useStore();
  const habits = useMemo(() => trainingHabits(state.workouts, exercises, date), [state.workouts, exercises, date]);
  const advanced = !!state.trainAdvanced || habits.usesSplit;
  const suggestion = useMemo(() => suggestToday(state.workouts, exercises, date, advanced), [state.workouts, exercises, date, advanced]);
  const [showMore, setShowMore] = useState(advanced);
  const rec = useMemo(() => new Map(recovery(state.workouts, exercises, date).map((r) => [r.muscle, r])), [state.workouts, exercises, date]);
  const summary = habitsSummary(habits);

  const lastOf = (c: Choice) => {
    const w = sortWorkouts(state.workouts).find((x) => workoutType(x, exercises) === c);
    return w ? daysBetween(w.date, date) : undefined;
  };
  const sug = choiceInfo(suggestion.choice)!;
  const tiles = CHOICES.filter((c) => showMore || !c.advanced);

  return (
    <>
      <h1>What are we doing today?</h1>
      <button className="suggest" onClick={() => onPick(suggestion.choice)}>
        <span className="suggest-emoji" aria-hidden>
          {sug.emoji}
        </span>
        <span className="grow">
          <small>Suggested for you</small>
          <b>{sug.label}</b>
          <span className="suggest-why">{suggestion.reason}</span>
        </span>
        <span className="suggest-go" aria-hidden>
          ›
        </span>
      </button>
      {summary && <p className="hint">📊 Your routine: {summary}</p>}

      <div className="tiles">
        {tiles.map((c) => {
          const tired = c.muscles.filter((m) => rec.get(m)?.recovered === false);
          const ago = lastOf(c.id);
          return (
            <button key={c.id} className={`tile ${c.id === suggestion.choice ? 'suggested' : ''}`} onClick={() => onPick(c.id)}>
              <span className="tile-emoji" aria-hidden>
                {c.emoji}
              </span>
              <b>{c.label}</b>
              <small>{c.blurb}</small>
              {tired.length > 0 ? (
                <small className="warn">⚠ {tired.slice(0, 2).join(', ')} still recovering</small>
              ) : ago !== undefined ? (
                <small className="muted">last: {ago === 0 ? 'today' : ago === 1 ? 'yesterday' : `${ago} days ago`}</small>
              ) : null}
            </button>
          );
        })}
      </div>
      <button
        className="link"
        onClick={() => {
          setShowMore(!showMore);
          if (!showMore) update((s) => ({ ...s, trainAdvanced: true }));
        }}
      >
        {showMore ? 'Fewer options' : 'More options: Push / Pull / Core (for more advanced training)'}
      </button>
    </>
  );
}

function PlanCard({ choice, onBack }: { choice: Choice; onBack: () => void }) {
  const { state, exercises, date } = useStore();
  const start = useStartSession();
  const [seed, setSeed] = useState(() => Math.floor(Math.random() * 1e9));
  const [standard, setStandard] = useState(false);
  const plan = useMemo(() => planFor(choice, state.workouts, exercises, date, seed, standard), [choice, state.workouts, exercises, date, seed, standard]);
  const hasUsual = useMemo(() => !!usualPlan(choice, state.workouts, exercises, date), [choice, state.workouts, exercises, date]);
  const info = choiceInfo(choice)!;
  const tired = recovery(state.workouts, exercises, date).filter((r) => !r.recovered && info.muscles.includes(r.muscle));

  if (!plan) return null;
  return (
    <Card
      title={
        <>
          {info.emoji} {plan.title}
        </>
      }
      action={
        choice === 'surprise' && (
          <button className="btn small" onClick={() => setSeed((s) => s + 1)}>
            ↻ Shuffle
          </button>
        )
      }
    >
      <button className="link" onClick={onBack}>
        ‹ Choose something else
      </button>
      {tired.length > 0 && (
        <p className="callout warn">
          Heads up: {tired.map((t) => t.muscle).join(', ')} trained {tired[0].days === 0 ? 'today' : 'yesterday'}. You can still go, but keep it lighter.
        </p>
      )}
      {plan.usual && <p className="hint">Built from the exercises you usually do on {info.label.toLowerCase()}, with progression targets.</p>}
      <RecList items={plan.items} exercises={exercises} />
      <button className="btn primary" onClick={() => start(plan)}>
        Start workout
      </button>
      {hasUsual && (
        <button className="link" onClick={() => setStandard(!standard)}>
          {standard ? 'Use my usual exercises' : 'Try the standard plan instead'}
        </button>
      )}
    </Card>
  );
}

function RunCard({ onBack }: { onBack: () => void }) {
  const { state, update, date, weightKg } = useStore();
  const plan = useMemo(() => runPlan(state.workouts), [state.workouts]);
  const [minutes, setMinutes] = useState<number | ''>(plan.minutes);
  const [km, setKm] = useState<number | ''>('');
  const [kind, setKind] = useState<RunLog['kind']>(plan.kind);
  const [saved, setSaved] = useState<RunLog | null>(null);

  if (saved) {
    const kcal = runKcal(saved, weightKg);
    return (
      <Card title="🏃 Run saved!">
        <p>
          {saved.minutes} min{saved.distanceKm ? ` · ${saved.distanceKm} km · ${paceText(saved.minutes, saved.distanceKm)}` : ''}
        </p>
        <p className="callout">You burned roughly {kcal} kcal. Since you’re bulking, eat about that much extra today (e.g. a banana + a glass of milk).</p>
        <button className="btn" onClick={onBack}>
          Done
        </button>
      </Card>
    );
  }

  return (
    <Card title={`🏃 ${plan.title}`}>
      <button className="link" onClick={onBack}>
        ‹ Choose something else
      </button>
      <p className="hint">{plan.how}</p>
      {plan.last && (
        <p className="muted small">
          Last run: {relativeDay(plan.last.date, date)} · {plan.last.minutes} min
          {plan.last.distanceKm ? ` · ${plan.last.distanceKm} km · ${paceText(plan.last.minutes, plan.last.distanceKm)}` : ''}
        </p>
      )}
      <div className="segmented">
        {(['easy', 'intervals', 'long'] as const).map((k) => (
          <button key={k} className={kind === k ? 'active' : ''} onClick={() => setKind(k)}>
            {k === 'easy' ? 'Easy' : k === 'intervals' ? 'Intervals' : 'Long'}
          </button>
        ))}
      </div>
      <div className="grid-2">
        <NumberField label="Time" value={minutes} onChange={setMinutes} step={5} suffix="min" />
        <NumberField label="Distance (optional)" value={km} onChange={setKm} step={0.5} suffix="km" />
      </div>
      {minutes !== '' && km !== '' && km > 0 && <p className="muted small">Pace: {paceText(minutes, km)}</p>}
      <button
        className="btn primary"
        disabled={!minutes}
        onClick={() => {
          const run: RunLog = { minutes: Number(minutes), distanceKm: km === '' ? undefined : Number(km), kind };
          update((s) => ({ ...s, workouts: [...s.workouts, { id: uid(), date, type: 'run', run, exercises: [] }] }));
          setSaved(run);
        }}
      >
        Save run
      </button>
    </Card>
  );
}

function RestCard({ onBack }: { onBack: () => void }) {
  const { targets } = useStore();
  return (
    <Card title="😴 Rest day">
      <p>Good call. Muscles grow while you recover, not while you train.</p>
      <ul className="compact">
        <li>Still hit your protein{targets ? ` (${targets.protein} g)` : ''} and calories: rest days count for bulking too.</li>
        <li>A walk or some stretching is great.</li>
        <li>Aim for 8 hours of sleep tonight.</li>
      </ul>
      <button className="link" onClick={onBack}>
        ‹ Changed my mind
      </button>
    </Card>
  );
}

function RecList({ items, exercises }: { items: Recommendation[]; exercises: Map<string, Exercise> }) {
  return (
    <ol className="rec-list">
      {items.map((r, i) => {
        const ex = exercises.get(r.exerciseId);
        return (
          <li key={i}>
            <div className="row between">
              <b>{ex?.name ?? r.exerciseId}</b>
              <span className="num">
                {r.sets} × {r.target}
                {unitFor(ex)}
                {ex?.perSide ? ' /side' : ''}
              </span>
            </div>
            <small className="muted">
              {r.note}
              {r.last && ` Last: ${r.last.join(', ')}.`}
            </small>
          </li>
        );
      })}
    </ol>
  );
}

function HistoryItem({ w, exercises, onDelete }: { w: Workout; exercises: Map<string, Exercise>; onDelete: () => void }) {
  const program = PROGRAMS.find((p) => p.id === w.programId);
  const day = program?.days.find((d) => d.id === w.dayId);
  const info = choiceInfo(workoutType(w, exercises));
  const title = w.note === 'Quick log' ? `Quick log (${info?.label.toLowerCase() ?? 'mixed'})` : day ? `Full body (${day.id})` : info?.label ?? w.note ?? 'Workout';
  return (
    <li className="history">
      <div className="row between">
        <b>
          {info?.emoji ?? '🏋️'} {relativeDay(w.date)} · {title}
        </b>
        <button className="icon-btn" aria-label="Delete workout" onClick={() => confirm('Delete this workout?') && onDelete()}>
          🗑
        </button>
      </div>
      {w.run && (
        <div className="muted small">
          {w.run.kind === 'intervals' ? 'Intervals' : w.run.kind === 'long' ? 'Long run' : 'Easy run'}: {w.run.minutes} min
          {w.run.distanceKm ? ` · ${w.run.distanceKm} km · ${paceText(w.run.minutes, w.run.distanceKm)}` : ''}
        </div>
      )}
      {w.exercises.map((e, i) => {
        const ex = exercises.get(e.exerciseId);
        const values = e.sets.map((s) => `${s.value}${ex?.kind === 'time' ? 's' : ''}${s.weightKg ? `@${s.weightKg}kg` : ''}`);
        return (
          <div key={i} className="muted small">
            {ex?.name ?? e.exerciseId}: {values.join(', ')}
          </div>
        );
      })}
    </li>
  );
}

function QuickLog() {
  const { state, update, exercises, date } = useStore();
  const [text, setText] = useState('');
  const [result, setResult] = useState<ParseResult | null>(null);
  const [logged, setLogged] = useState('');
  const [newMuscle, setNewMuscle] = useState<MuscleGroup>('chest');

  const log = (lines: ParseResult['lines']) => {
    if (!lines.length) return;
    update((s) => {
      // Append to today's quick-log workout, or create one.
      const existing = s.workouts.find((w) => w.date === date && !w.programId && w.note === 'Quick log');
      const add = lines.map((l) => ({ exerciseId: l.exerciseId, sets: l.sets }));
      const workouts = existing
        ? s.workouts.map((w) => (w === existing ? { ...w, exercises: [...w.exercises, ...add] } : w))
        : [...s.workouts, { id: uid(), date, note: 'Quick log', exercises: add }];
      return { ...s, workouts };
    });
    setLogged(lines.map((l) => `${l.sets.length}×${l.sets[0].value} ${exercises.get(l.exerciseId)?.name}`).join(', '));
  };

  const submit = () => {
    const r = parseQuickLog(text, [...exercises.values()]);
    log(r.lines);
    setResult(r);
    setText(r.errors.map((e) => e.raw).join('\n'));
  };

  const unknown = result?.errors.find((e) => e.reason === 'unknown_exercise');

  return (
    <Card title="Quick log">
      <p className="hint">Write what you did, like “5x10 push ups”, “3x30s plank” or “10, 8, 8 dips”. One per line.</p>
      <div className="row gap-s">
        <textarea
          rows={2}
          value={text}
          placeholder="5x10 push ups"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              submit();
            }
          }}
        />
        <button className="btn primary" onClick={submit} disabled={!text.trim()}>
          Log
        </button>
      </div>
      {logged && <p className="hint ok">✓ Logged {logged}</p>}
      {result?.errors.some((e) => e.reason === 'format') && <p className="hint warn">Couldn’t read some lines. Try the format “sets x reps exercise”.</p>}
      {unknown && (
        <div className="callout">
          <p>
            “{unknown.name}” isn’t in the exercise list yet. Add it as a new exercise?
          </p>
          <div className="row gap-s">
            <select value={newMuscle} onChange={(e) => setNewMuscle(e.target.value as MuscleGroup)} aria-label="Main muscle">
              {MUSCLE_GROUPS.map((m) => (
                <option key={m}>{m}</option>
              ))}
            </select>
            <button
              className="btn small primary"
              onClick={() => {
                const name = unknown.name!.replace(/\b\w/g, (c) => c.toUpperCase());
                const ex: Exercise = { id: `custom-${uid()}`, name, muscles: [newMuscle], kind: /plank|hold|sit/.test(name.toLowerCase()) ? 'time' : 'reps', equipment: 'none', custom: true };
                update((s) => ({ ...s, customExercises: [...s.customExercises, ex] }));
                log([{ raw: unknown.raw, exerciseId: ex.id, sets: unknown.sets! }]);
                const remaining = (result?.errors ?? []).filter((e) => e !== unknown);
                setResult({ lines: [], errors: remaining });
                setText(remaining.map((e) => e.raw).join('\n'));
                // Map lookup in `log` runs before state refresh; show a direct message instead.
                setLogged(`${unknown.sets!.length}×${unknown.sets![0].value} ${name}`);
              }}
            >
              Add & log
            </button>
          </div>
        </div>
      )}
      {state.customExercises.length > 0 && <p className="hint">Your custom exercises: {state.customExercises.map((e) => e.name).join(', ')}</p>}
    </Card>
  );
}

function SessionView({ session }: { session: ActiveSession }) {
  const { state, update, exercises } = useStore();
  const [restSignal, setRestSignal] = useState(0);
  const [prs, setPrs] = useState<string[] | null>(null);

  const setSession = (fn: (s: ActiveSession) => ActiveSession) => update((s) => (s.activeSession ? { ...s, activeSession: fn(s.activeSession) } : s));
  const editSet = (i: number, j: number, patch: Partial<ActiveSession['items'][0]['sets'][0]>) =>
    setSession((s) => ({
      ...s,
      items: s.items.map((it, a) => (a !== i ? it : { ...it, sets: it.sets.map((st, b) => (b !== j ? st : { ...st, ...patch })) })),
    }));

  const doneSets = session.items.reduce((n, it) => n + it.sets.filter((s) => s.done).length, 0);
  const totalSets = session.items.reduce((n, it) => n + it.sets.length, 0);

  const finish = () => {
    const workout: Workout = {
      id: uid(),
      date: session.date,
      type: session.type,
      programId: session.programId,
      dayId: session.dayId,
      exercises: session.items
        .map((it) => ({
          exerciseId: it.exerciseId,
          target: it.target,
          sets: it.sets.filter((s) => s.done && s.value > 0).map(({ value, weightKg }) => (weightKg ? { value, weightKg } : { value })),
        }))
        .filter((e) => e.sets.length),
    };
    const records = newRecords(workout, state.workouts);
    update((s) => ({ ...s, workouts: workout.exercises.length ? [...s.workouts, workout] : s.workouts, activeSession: undefined }));
    if (records.length) setPrs(records);
  };

  if (prs) {
    return (
      <Card title="New personal records! 🏆">
        <ul className="list">
          {prs.map((id) => (
            <li key={id}>{exercises.get(id)?.name}</li>
          ))}
        </ul>
        <button className="btn primary" onClick={() => setPrs(null)}>
          Nice
        </button>
      </Card>
    );
  }

  return (
    <div className="stack">
      <div className="sticky-top">
        <div className="row between">
          <h2>{session.title}</h2>
          <span className="muted num">
            {doneSets}/{totalSets} sets
          </span>
        </div>
        <RestTimer seconds={state.restSeconds} onChangeSeconds={(s) => update((x) => ({ ...x, restSeconds: s }))} startSignal={restSignal} />
      </div>

      {session.items.map((it, i) => {
        const ex = exercises.get(it.exerciseId);
        const step = stepFor(ex);
        return (
          <Card
            key={i}
            title={ex?.name ?? it.exerciseId}
            action={
              <span className="muted small num">
                target {it.target}
                {unitFor(ex)}
                {ex?.perSide ? ' /side' : ''}
              </span>
            }
          >
            {ex?.tip && <p className="hint">{ex.tip}</p>}
            <div className="sets">
              {it.sets.map((st, j) => (
                <div key={j} className={`set-row ${st.done ? 'done' : ''}`}>
                  <span className="set-n">{j + 1}</span>
                  <div className="stepper">
                    <button onClick={() => editSet(i, j, { value: Math.max(0, st.value - step) })} aria-label="Less">
                      −
                    </button>
                    <input
                      type="number"
                      inputMode="numeric"
                      value={st.value}
                      onChange={(e) => editSet(i, j, { value: Number(e.target.value) || 0 })}
                      aria-label={`Set ${j + 1} ${ex?.kind === 'time' ? 'seconds' : 'reps'}`}
                    />
                    <button onClick={() => editSet(i, j, { value: st.value + step })} aria-label="More">
                      +
                    </button>
                  </div>
                  <span className="muted small">{ex?.kind === 'time' ? 'sec' : 'reps'}</span>
                  <button
                    className={`check ${st.done ? 'on' : ''}`}
                    aria-label={st.done ? 'Mark set not done' : 'Mark set done'}
                    onClick={() => {
                      editSet(i, j, { done: !st.done });
                      if (!st.done) setRestSignal((n) => n + 1);
                    }}
                  >
                    ✓
                  </button>
                </div>
              ))}
            </div>
            <div className="row gap-s">
              <button
                className="link"
                onClick={() =>
                  setSession((s) => ({
                    ...s,
                    items: s.items.map((x, a) => (a === i ? { ...x, sets: [...x.sets, { value: x.sets[x.sets.length - 1]?.value ?? x.target, done: false }] } : x)),
                  }))
                }
              >
                + Add set
              </button>
              {it.sets.length > 1 && (
                <button className="link muted" onClick={() => setSession((s) => ({ ...s, items: s.items.map((x, a) => (a === i ? { ...x, sets: x.sets.slice(0, -1) } : x)) }))}>
                  − Remove set
                </button>
              )}
            </div>
          </Card>
        );
      })}

      <div className="row gap-s">
        <button className="btn danger" onClick={() => confirm('Discard this workout?') && update((s) => ({ ...s, activeSession: undefined }))}>
          Discard
        </button>
        <button className="btn primary grow" onClick={finish} disabled={doneSets === 0}>
          Finish workout
        </button>
      </div>
      <p className="hint center">Tick ✓ after each set: it saves the set and starts the rest timer.</p>
    </div>
  );
}
