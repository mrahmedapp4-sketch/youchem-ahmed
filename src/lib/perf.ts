// Adaptive rendering: phones that can't keep up with live blur get the "lite"
// look (same design, solid surfaces instead of blurred glass).
// index.html already applies it up front for very low-memory devices; this
// measures real frame times once per session and remembers the answer.

const KEY = 'youchem_perf';
const SAMPLE_FRAMES = 90;
const SLOW_FRAME_MS = 28; // well below 60fps (16.7ms) — clearly janky
const SLOW_SHARE = 0.3; // 30% of frames slow → switch to lite

function enableLite() {
  document.documentElement.classList.add('lite');
  try { localStorage.setItem(KEY, 'lite'); } catch { /* storage may be blocked */ }
}

function probe() {
  if (document.visibilityState !== 'visible') return;
  let last = performance.now();
  let frames = 0;
  let slow = 0;
  const tick = (now: number) => {
    // A long gap means the tab was hidden or the page was busy loading something
    // once; only steady-state stutter should count.
    const delta = now - last;
    last = now;
    if (delta < 500) {
      frames++;
      if (delta > SLOW_FRAME_MS) slow++;
    }
    if (document.visibilityState !== 'visible') return;
    if (frames < SAMPLE_FRAMES) {
      requestAnimationFrame(tick);
    } else if (slow / frames > SLOW_SHARE) {
      enableLite();
    }
  };
  requestAnimationFrame(tick);
}

export function startPerfProbe() {
  if (typeof window === 'undefined') return;
  if (document.documentElement.classList.contains('lite')) return;
  // Wait until the first screen has settled so start-up work isn't mistaken for jank.
  const start = () => window.setTimeout(probe, 2500);
  if (document.readyState === 'complete') start();
  else window.addEventListener('load', start, { once: true });
}
