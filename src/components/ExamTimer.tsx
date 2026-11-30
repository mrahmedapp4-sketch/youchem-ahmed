import { useEffect, useRef, useState } from 'react';
import { Clock } from 'lucide-react';

export interface ExamTiming {
  examDurationMinutes: number;
  startedAt: string | null;
  serverNow: string;
}

/**
 * Converts the server's timing info into a deadline on this device's clock,
 * correcting for any difference between the device clock and the server.
 */
export function getLocalDeadline(timing: ExamTiming | null | undefined): number | null {
  if (!timing || !timing.startedAt || !(timing.examDurationMinutes > 0)) return null;
  const clockOffset = Date.now() - Date.parse(timing.serverNow);
  return Date.parse(timing.startedAt) + timing.examDurationMinutes * 60_000 + clockOffset;
}

/** Seconds left until `deadline` (null = no time limit). Calls onExpire once at zero. */
export function useExamCountdown(deadline: number | null, onExpire: () => void): number | null {
  const [secondsLeft, setSecondsLeft] = useState<number | null>(
    deadline ? Math.max(0, Math.ceil((deadline - Date.now()) / 1000)) : null,
  );
  const expireRef = useRef(onExpire);
  expireRef.current = onExpire;

  useEffect(() => {
    if (!deadline) { setSecondsLeft(null); return; }
    let fired = false;
    const tick = () => {
      const left = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      setSecondsLeft(left);
      if (left === 0 && !fired) {
        fired = true;
        expireRef.current();
      }
    };
    tick();
    const id = window.setInterval(tick, 500);
    return () => window.clearInterval(id);
  }, [deadline]);

  return secondsLeft;
}

export function formatExamTime(totalSeconds: number): string {
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const s = totalSeconds % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

export function ExamTimerBadge({ secondsLeft }: { secondsLeft: number | null }) {
  if (secondsLeft === null) return null;
  const tone =
    secondsLeft <= 60
      ? 'bg-red-500/15 text-red-500 border-red-500/30 animate-pulse'
      : secondsLeft <= 180
        ? 'bg-amber-500/15 text-amber-600 border-amber-500/30'
        : 'bg-indigo-500/10 text-indigo-600 border-indigo-500/25';
  return (
    <span
      role="timer"
      aria-live={secondsLeft <= 60 ? 'assertive' : 'off'}
      aria-label={`الوقت المتبقي ${formatExamTime(secondsLeft)}`}
      className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border font-mono font-bold text-sm tabular-nums shrink-0 ${tone}`}
      dir="ltr"
    >
      <Clock className="w-4 h-4" />
      {formatExamTime(secondsLeft)}
    </span>
  );
}

/** Keeps in-progress answers on this device so a refresh or crash doesn't lose them. */
export function loadSavedAnswers(key: string | null, count: number): string[] {
  const empty = Array(count).fill('');
  if (!key) return empty;
  try {
    const saved = JSON.parse(localStorage.getItem(key) || 'null');
    return Array.isArray(saved) && saved.length === count ? saved.map((a) => (typeof a === 'string' ? a : '')) : empty;
  } catch {
    return empty;
  }
}

export function saveAnswers(key: string | null, answers: string[]) {
  if (!key) return;
  try { localStorage.setItem(key, JSON.stringify(answers)); } catch { /* storage full/blocked */ }
}

export function clearSavedAnswers(key: string | null) {
  if (!key) return;
  try { localStorage.removeItem(key); } catch { /* ignore */ }
}

export const answersStorageKey = (lessonId: string, startedAt: string | null | undefined) =>
  startedAt ? `youchem_exam_${lessonId}_${startedAt}` : null;
