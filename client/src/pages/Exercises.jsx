import ExerciseLibrary from '../components/ExerciseLibrary.jsx';
import { PageHeader } from '../components/ui.jsx';

export default function Exercises() {
  return (
    <div>
      <PageHeader title="Exercise library" subtitle="Which machine to use, how to do each exercise and which muscles it works" />
      <ExerciseLibrary />
    </div>
  );
}
