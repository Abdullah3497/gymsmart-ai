import { MUSCLES } from '../data/exercises.js';

// Simple front/back body diagram. Each muscle region has an id from MUSCLES;
// primary muscles are drawn red, secondary orange, the rest neutral.

const FRONT = [
  { m: 'shoulders', d: 'M30 46 Q38 38 46 44 L44 56 Q35 58 30 54 Z' },
  { m: 'shoulders', d: 'M90 46 Q82 38 74 44 L76 56 Q85 58 90 54 Z' },
  { m: 'chest', d: 'M46 44 L59 44 L59 66 Q50 68 44 62 Z' },
  { m: 'chest', d: 'M74 44 L61 44 L61 66 Q70 68 76 62 Z' },
  { m: 'biceps', d: 'M30 56 Q36 58 41 58 L40 82 Q34 84 29 80 Z' },
  { m: 'biceps', d: 'M90 56 Q84 58 79 58 L80 82 Q86 84 91 80 Z' },
  { m: 'forearms', d: 'M29 83 L40 84 L36 112 L27 110 Z' },
  { m: 'forearms', d: 'M91 83 L80 84 L84 112 L93 110 Z' },
  { m: 'abs', d: 'M51 69 L69 69 L68 106 Q60 110 52 106 Z' },
  { m: 'obliques', d: 'M44 65 L50 69 L51 105 L45 100 Z' },
  { m: 'obliques', d: 'M76 65 L70 69 L69 105 L75 100 Z' },
  { m: 'quads', d: 'M44 114 L58 120 L57 168 Q49 172 44 166 Q40 140 44 114 Z' },
  { m: 'quads', d: 'M76 114 L62 120 L63 168 Q71 172 76 166 Q80 140 76 114 Z' },
  { m: 'calves', d: 'M45 178 L56 178 L55 222 L48 222 Z' },
  { m: 'calves', d: 'M75 178 L64 178 L65 222 L72 222 Z' },
];

const BACK = [
  { m: 'traps', d: 'M50 36 L70 36 L80 46 L60 60 L40 46 Z' },
  { m: 'rearDelts', d: 'M30 46 Q36 40 42 46 L44 56 Q35 58 30 54 Z' },
  { m: 'rearDelts', d: 'M90 46 Q84 40 78 46 L76 56 Q85 58 90 54 Z' },
  { m: 'upperBack', d: 'M46 50 L60 61 L74 50 L72 70 L48 70 Z' },
  { m: 'lats', d: 'M44 56 L48 72 L54 92 Q46 88 44 78 Z' },
  { m: 'lats', d: 'M76 56 L72 72 L66 92 Q74 88 76 78 Z' },
  { m: 'lowerBack', d: 'M52 82 L68 82 L69 106 L51 106 Z' },
  { m: 'triceps', d: 'M30 56 Q36 58 41 58 L40 82 Q34 84 29 80 Z' },
  { m: 'triceps', d: 'M90 56 Q84 58 79 58 L80 82 Q86 84 91 80 Z' },
  { m: 'forearms', d: 'M29 83 L40 84 L36 112 L27 110 Z' },
  { m: 'forearms', d: 'M91 83 L80 84 L84 112 L93 110 Z' },
  { m: 'glutes', d: 'M44 106 L59 108 L59 128 Q48 132 43 122 Z' },
  { m: 'glutes', d: 'M76 106 L61 108 L61 128 Q72 132 77 122 Z' },
  { m: 'hamstrings', d: 'M44 130 L58 132 L57 170 Q49 172 45 166 Z' },
  { m: 'hamstrings', d: 'M76 130 L62 132 L63 170 Q71 172 75 166 Z' },
  { m: 'calves', d: 'M44 176 L57 176 L55 214 Q49 218 45 210 Z' },
  { m: 'calves', d: 'M76 176 L63 176 L65 214 Q71 218 75 210 Z' },
];

function Silhouette() {
  return (
    <g className="fill-slate-100 stroke-slate-300 dark:fill-slate-800 dark:stroke-slate-600" strokeWidth="1">
      <circle cx="60" cy="20" r="12" />
      <rect x="54" y="30" width="12" height="8" rx="2" />
      <path d="M30 46 Q60 30 90 46 L94 112 L84 114 L78 66 L77 112 L80 170 L76 226 L64 228 L60 130 L56 228 L44 226 L40 170 L43 112 L42 66 L36 114 L26 112 Z" />
    </g>
  );
}

function regionClass(muscle, primary, secondary, active) {
  if (primary.includes(muscle)) return 'fill-red-500';
  if (secondary.includes(muscle)) return 'fill-orange-300';
  if (active === muscle) return 'fill-teal-400';
  return 'fill-slate-200 dark:fill-slate-700';
}

function Figure({ label, regions, primary, secondary, active, onSelect }) {
  return (
    <figure className="flex flex-col items-center">
      <svg viewBox="0 0 120 236" className="h-56 w-auto" role="img" aria-label={`${label} muscles`}>
        <Silhouette />
        {regions.map((r, i) => (
          <path
            key={`${r.m}-${i}`}
            d={r.d}
            data-muscle={r.m}
            className={`${regionClass(r.m, primary, secondary, active)} stroke-white transition dark:stroke-slate-900 ${
              onSelect ? 'cursor-pointer hover:opacity-80' : ''
            }`}
            strokeWidth="1"
            onClick={onSelect ? () => onSelect(r.m) : undefined}
          >
            <title>{MUSCLES[r.m]}</title>
          </path>
        ))}
      </svg>
      <figcaption className="mt-1 text-xs font-medium text-slate-500">{label}</figcaption>
    </figure>
  );
}

export default function MuscleMap({ primary = [], secondary = [], active = '', onSelect, showLegend = true }) {
  return (
    <div>
      <div className="flex justify-center gap-4">
        <Figure label="Front" regions={FRONT} primary={primary} secondary={secondary} active={active} onSelect={onSelect} />
        <Figure label="Back" regions={BACK} primary={primary} secondary={secondary} active={active} onSelect={onSelect} />
      </div>
      {showLegend && (
        <div className="mt-2 flex flex-wrap justify-center gap-3 text-xs text-slate-500">
          <span className="inline-flex items-center gap-1"><span className="h-3 w-3 rounded-sm bg-red-500" /> Main muscle</span>
          <span className="inline-flex items-center gap-1"><span className="h-3 w-3 rounded-sm bg-orange-300" /> Also works</span>
          {onSelect && <span className="inline-flex items-center gap-1"><span className="h-3 w-3 rounded-sm bg-teal-400" /> Selected</span>}
        </div>
      )}
    </div>
  );
}
