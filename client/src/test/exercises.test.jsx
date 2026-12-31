import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import ExerciseLibrary from '../components/ExerciseLibrary.jsx';
import { EXERCISES, MUSCLES, filterExercises } from '../data/exercises.js';

describe('exercise library', () => {
  it('every exercise has a machine, steps and known muscles', () => {
    for (const e of EXERCISES) {
      expect(e.machine).toBeTruthy();
      expect(e.steps.length).toBeGreaterThan(1);
      for (const m of [...e.primary, ...e.secondary]) expect(MUSCLES[m]).toBeTruthy();
    }
  });

  it('filters by muscle, body part and search text', () => {
    expect(filterExercises(EXERCISES, { muscle: 'calves' }).every((e) => [...e.primary, ...e.secondary].includes('calves'))).toBe(true);
    expect(filterExercises(EXERCISES, { bodyPart: 'Chest' }).every((e) => e.bodyPart === 'Chest')).toBe(true);
    expect(filterExercises(EXERCISES, { query: 'leg press machine' }).map((e) => e.id)).toEqual(['leg-press']);
  });

  it('clicking a body part filters the list and an exercise shows how to do it', () => {
    const { container } = render(<ExerciseLibrary />);
    fireEvent.click(container.querySelector('path[data-muscle="hamstrings"]'));
    expect(screen.getByText(/Showing/)).toHaveTextContent('Hamstrings');
    expect(screen.queryByText('Barbell Bench Press')).toBeNull();
    fireEvent.click(screen.getByText('Lying Leg Curl'));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('Leg curl machine')).toBeInTheDocument();
    expect(within(dialog).getByText('How to do it')).toBeInTheDocument();
    expect(within(dialog).getByText(/Curl your heels towards your glutes/)).toBeInTheDocument();
  });
});
