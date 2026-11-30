import { useEffect, useRef, useState } from 'react';
import { Clock } from 'lucide-react';

const secondsUntil = (deadline: number) => Math.max(0, Math.ceil((deadline - Date.now()) / 1000));

/** Countdown for a timed exam. Calls `onExpire` once when it reaches zero. */
export function ExamTimer({ deadline, onExpire }: { deadline: number; onExpire: () => void }) {
  const [secondsLeft, setSecondsLeft] = useState(() => secondsUntil(deadline));
  // Always call the latest handler, which sees the student's current answers.
  const onExpireRef = useRef(onExpire);
  onExpireRef.current = onExpire;

  useEffect(() => {
    let interval: ReturnType<typeof setInterval> | undefined;
    let expired = false;
    // Based on the deadline, so a background tab can't slow the clock down.
    const tick = () => {
      const left = secondsUntil(deadline);
      setSecondsLeft(left);
      if (left === 0 && !expired) {
        expired = true;
        clearInterval(interval);
        onExpireRef.current();
      }
    };
    interval = setInterval(tick, 500);
    return () => clearInterval(interval);
  }, [deadline]);

  const minutes = String(Math.floor(secondsLeft / 60)).padStart(2, '0');
  const seconds = String(secondsLeft % 60).padStart(2, '0');

  return (
    <span
      role="timer"
      dir="ltr"
      className={`inline-flex items-center gap-1.5 text-sm font-bold px-3 py-1 mx-2 rounded-full shrink-0 ${
        secondsLeft <= 60 ? 'bg-red-100 text-red-600 animate-pulse'
          : secondsLeft <= 180 ? 'bg-amber-100 text-amber-700'
          : 'bg-slate-100 text-slate-600'
      }`}
    >
      <Clock className="w-3.5 h-3.5" />
      {minutes}:{seconds}
    </span>
  );
}
