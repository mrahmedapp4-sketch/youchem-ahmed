import { useEffect, useState } from 'react';
import { ChevronDown } from 'lucide-react';

// Long lists (thousands of codes or students) render in pages of `step` rows.
// Rendering everything at once froze the page on every keystroke and click.

/** The first `limit` items, growing by `step`; resets when `resetKey` changes (new search/filter). */
export function useShowMore<T>(items: T[], step = 100, resetKey: unknown = null) {
  const [limit, setLimit] = useState(step);
  useEffect(() => { setLimit(step); }, [resetKey, step]);
  return {
    visible: items.length > limit ? items.slice(0, limit) : items,
    shown: Math.min(limit, items.length),
    total: items.length,
    showMore: () => setLimit((l) => l + step),
  };
}

export function ShowMoreButton({ shown, total, step = 100, onMore }: {
  shown: number; total: number; step?: number; onMore: () => void;
}) {
  if (shown >= total) return null;
  const next = Math.min(step, total - shown);
  return (
    <div className="flex flex-wrap items-center justify-center gap-2 px-4 py-4 text-sm">
      <span className="text-slate-500">
        معروض <span dir="ltr" className="font-semibold tabular-nums">{shown.toLocaleString('en-US')}</span> من{' '}
        <span dir="ltr" className="font-semibold tabular-nums">{total.toLocaleString('en-US')}</span>
      </span>
      <button
        type="button"
        onClick={onMore}
        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl font-semibold text-indigo-600 bg-indigo-50 hover:bg-indigo-100 border border-indigo-100"
      >
        <ChevronDown className="w-4 h-4" />
        اعرض {next} كمان
      </button>
    </div>
  );
}
