import { useMemo, useState } from 'react';
import { CheckCircle2, Dumbbell, Lightbulb, Search, XCircle } from 'lucide-react';
import { BODY_PARTS, EXERCISES, LEVELS, MUSCLES, filterExercises } from '../data/exercises.js';
import MuscleMap from './MuscleMap.jsx';
import { Badge, Card, EmptyState, Modal } from './ui.jsx';

const LEVEL_TONES = { Beginner: 'green', Intermediate: 'amber', Advanced: 'red' };

function muscleNames(ids) {
  return ids.map((m) => MUSCLES[m] || m).join(', ');
}

export function ExerciseDetail({ exercise }) {
  return (
    <div className="grid gap-6 md:grid-cols-[auto,1fr]">
      <div>
        <MuscleMap primary={exercise.primary} secondary={exercise.secondary} />
        <dl className="mt-4 space-y-2 text-sm">
          <div>
            <dt className="text-xs uppercase tracking-wide text-slate-500">Main muscles</dt>
            <dd className="font-medium text-red-600 dark:text-red-400">{muscleNames(exercise.primary)}</dd>
          </div>
          {exercise.secondary.length > 0 && (
            <div>
              <dt className="text-xs uppercase tracking-wide text-slate-500">Also works</dt>
              <dd className="font-medium text-orange-600 dark:text-orange-300">{muscleNames(exercise.secondary)}</dd>
            </div>
          )}
        </dl>
      </div>
      <div className="space-y-5 text-sm">
        <div className="flex flex-wrap gap-2">
          <Badge tone="teal">{exercise.bodyPart}</Badge>
          <Badge tone={LEVEL_TONES[exercise.level]}>{exercise.level}</Badge>
        </div>
        <div className="rounded-xl bg-slate-50 p-3 dark:bg-slate-800/60">
          <p className="flex items-center gap-2 font-medium"><Dumbbell size={16} /> Machine / equipment</p>
          <p className="mt-1 text-slate-600 dark:text-slate-300">{exercise.machine}</p>
          <p className="mt-2 text-xs text-slate-500">Suggested: {exercise.prescription}</p>
        </div>
        <div>
          <h3 className="mb-2 font-semibold">How to do it</h3>
          <ol className="list-decimal space-y-1.5 pl-5 text-slate-700 dark:text-slate-200">
            {exercise.steps.map((s) => <li key={s}>{s}</li>)}
          </ol>
        </div>
        {exercise.tips.length > 0 && (
          <div>
            <h3 className="mb-2 flex items-center gap-1.5 font-semibold"><Lightbulb size={15} className="text-amber-500" /> Tips</h3>
            <ul className="space-y-1">
              {exercise.tips.map((t) => (
                <li key={t} className="flex gap-2 text-slate-700 dark:text-slate-200"><CheckCircle2 size={15} className="mt-0.5 shrink-0 text-green-600" />{t}</li>
              ))}
            </ul>
          </div>
        )}
        {exercise.avoid.length > 0 && (
          <div>
            <h3 className="mb-2 font-semibold">Common mistakes</h3>
            <ul className="space-y-1">
              {exercise.avoid.map((t) => (
                <li key={t} className="flex gap-2 text-slate-700 dark:text-slate-200"><XCircle size={15} className="mt-0.5 shrink-0 text-red-500" />{t}</li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}

export default function ExerciseLibrary() {
  const [query, setQuery] = useState('');
  const [bodyPart, setBodyPart] = useState('');
  const [level, setLevel] = useState('');
  const [muscle, setMuscle] = useState('');
  const [selected, setSelected] = useState(null);

  const results = useMemo(() => filterExercises(EXERCISES, { query, bodyPart, muscle, level }), [query, bodyPart, muscle, level]);

  const chip = (active) =>
    `rounded-full px-3 py-1.5 text-xs font-medium transition ${
      active
        ? 'bg-navy-800 text-white dark:bg-teal-600'
        : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200'
    }`;

  return (
    <div className="grid gap-6 lg:grid-cols-[280px,1fr]">
      <Card className="h-fit p-4">
        <h2 className="mb-1 font-semibold">Pick a muscle</h2>
        <p className="mb-3 text-xs text-slate-500">Tap a body part to see exercises for it.</p>
        <MuscleMap active={muscle} onSelect={(m) => setMuscle((cur) => (cur === m ? '' : m))} showLegend={false} />
        {muscle && (
          <p className="mt-3 text-center text-sm">
            Showing <span className="font-semibold">{MUSCLES[muscle]}</span>{' '}
            <button type="button" className="text-xs text-teal-600 underline" onClick={() => setMuscle('')}>clear</button>
          </p>
        )}
      </Card>

      <div className="space-y-4">
        <div className="flex flex-col gap-3 sm:flex-row">
          <label className="relative flex-1">
            <span className="sr-only">Search exercises</span>
            <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search exercise, machine or muscle…"
              className="w-full rounded-xl border border-slate-200 bg-white py-2.5 pl-9 pr-3 text-sm dark:border-slate-700 dark:bg-slate-900"
            />
          </label>
          <select
            aria-label="Level"
            value={level}
            onChange={(e) => setLevel(e.target.value)}
            className="rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-900"
          >
            <option value="">All levels</option>
            {LEVELS.map((l) => <option key={l} value={l}>{l}</option>)}
          </select>
        </div>

        <div className="flex flex-wrap gap-2">
          <button type="button" className={chip(!bodyPart)} onClick={() => setBodyPart('')}>All</button>
          {BODY_PARTS.map((b) => (
            <button key={b} type="button" className={chip(bodyPart === b)} onClick={() => setBodyPart(bodyPart === b ? '' : b)}>{b}</button>
          ))}
        </div>

        <p className="text-xs text-slate-500">{results.length} exercise{results.length === 1 ? '' : 's'}</p>

        {results.length === 0 ? (
          <EmptyState title="No exercises found" body="Try another muscle, body part or search word." />
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {results.map((e) => (
              <button key={e.id} type="button" onClick={() => setSelected(e)} className="text-left">
                <Card className="h-full p-4 transition hover:border-teal-400 hover:shadow-md">
                  <div className="flex items-start justify-between gap-2">
                    <h3 className="font-semibold">{e.name}</h3>
                    <Badge tone={LEVEL_TONES[e.level]}>{e.level}</Badge>
                  </div>
                  <p className="mt-1 flex items-center gap-1.5 text-xs text-slate-500"><Dumbbell size={13} /> {e.machine}</p>
                  <p className="mt-3 text-xs">
                    <span className="font-medium text-red-600 dark:text-red-400">{muscleNames(e.primary)}</span>
                    {e.secondary.length > 0 && <span className="text-slate-500"> · {muscleNames(e.secondary)}</span>}
                  </p>
                  <p className="mt-2 text-xs text-teal-700 dark:text-teal-300">{e.prescription}</p>
                </Card>
              </button>
            ))}
          </div>
        )}
      </div>

      <Modal open={!!selected} title={selected?.name || ''} onClose={() => setSelected(null)} wide>
        {selected && <ExerciseDetail exercise={selected} />}
      </Modal>
    </div>
  );
}
