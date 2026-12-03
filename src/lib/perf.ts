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

// While the page scrolls, cards slide under a still mouse pointer and each one
// starts its hover effects (lift, colours), forcing a redraw every frame. That
// was the stutter on card-heavy pages (measured: 9–23 dropped frames per scroll).
// Fix: while the page scrolls, an invisible full-screen layer sits on top, so
// nothing underneath gets hovered; it goes away ~120ms after scrolling stops.
// Showing one element is cheap — toggling a page-wide class instead forced a
// style recalculation of every element (40–90ms on big pages).
// Mouse devices only: touch screens have no hover.
export function startScrollHoverGuard() {
  if (typeof window === 'undefined') return;
  if (!window.matchMedia('(hover: hover) and (pointer: fine)').matches) return;
  const shield = document.createElement('div');
  shield.setAttribute('aria-hidden', 'true');
  shield.style.cssText = 'position:fixed;inset:0;z-index:2147483647;display:none;';
  let timer: number | undefined;
  const hide = () => {
    shield.style.display = 'none';
    if (timer !== undefined) window.clearTimeout(timer);
    timer = undefined;
  };
  // Moving the mouse means the user is aiming at something: give hover back at once.
  shield.addEventListener('pointermove', hide);
  // A click that lands during the short scroll window must never be lost:
  // hide the shield and pass the click to whatever is underneath.
  shield.addEventListener('click', (event) => {
    hide();
    const target = document.elementFromPoint(event.clientX, event.clientY) as HTMLElement | null;
    if (target && target !== shield) {
      target.focus?.({ preventScroll: true });
      target.click();
    }
  });
  const attach = () => document.body.appendChild(shield);
  if (document.body) attach(); else document.addEventListener('DOMContentLoaded', attach, { once: true });
  // Page scroll only (no capture): wheel events over the shield keep scrolling
  // the page, while scrolling inside dialogs/lists is left alone.
  window.addEventListener('scroll', () => {
    if (timer === undefined) shield.style.display = 'block';
    else window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      shield.style.display = 'none';
      timer = undefined;
    }, 120);
  }, { passive: true });
}
