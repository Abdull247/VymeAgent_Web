import { useEffect, useRef } from 'react';
import { cn } from '../lib/utils';

interface MascotProps {
  size?: number;
  className?: string;
  onClick?: () => void;
}

/**
 * Seven-frame Vyme mascot, ported from the native Android animator.
 *
 * Every frame PNG is a different size and position inside its 1024 square, so
 * each layer carries the same alignment transform as the Kotlin app. The
 * current frame stays opaque while the next frame fades in on top of it, so
 * the body never dims and never jumps between frames.
 */

interface FrameDef {
  id: number;
  scaleX: number;
  scaleY: number;
  tx: number;
  ty: number;
}

const FRAMES: FrameDef[] = [
  { id: 1, scaleX: 1.03835, scaleY: 1.03971, tx: -1.7146, ty: -2.544 },
  { id: 2, scaleX: 1.00428, scaleY: 1.00348, tx: 1.3062, ty: -2.1831 },
  { id: 3, scaleX: 0.86593, scaleY: 0.86747, tx: 6.4922, ty: 6.0335 },
  { id: 4, scaleX: 0.88889, scaleY: 0.88615, tx: 5.5556, ty: 5.9952 },
  { id: 5, scaleX: 0.88889, scaleY: 0.88615, tx: 5.5556, ty: 5.9952 },
  { id: 6, scaleX: 1.00285, scaleY: 1.00817, tx: -0.2404, ty: -6.168 },
  { id: 7, scaleX: 0.97507, scaleY: 0.9807, tx: 1.5322, ty: -2.2435 },
];

const EDGES: Record<number, number[]> = {
  1: [2],
  2: [1, 3, 5, 6],
  3: [4],
  4: [3, 2, 5],
  5: [4, 2],
  6: [7, 2],
  7: [6, 2],
};

type Mood = 'CURIOUS' | 'CONTENT';
const MOOD_BASE: Record<Mood, number> = { CURIOUS: 7, CONTENT: 5 };

type ShakeKind = 'GENTLE' | 'PLAYFUL' | 'HELLO';

interface Step {
  frame: number;
  holdMs: number;
  fadeMs: number;
  shake?: ShakeKind;
}

interface Beat {
  steps: Step[];
  endMood: Mood;
  nextMin: number;
  nextMax: number;
}

const SHAKES: Record<
  ShakeKind,
  { duration: number; offsets: number[]; x: number[]; y: number[]; rot: number[]; scale: number[] }
> = {
  GENTLE: {
    duration: 620,
    offsets: [0, 0.18, 0.42, 0.62, 0.82, 1],
    x: [0, -3, 3, -2, 2, 0],
    y: [0, -2, -3, 0, 0, 0],
    rot: [0, -1.8, 1.8, -1.1, 0.8, 0],
    scale: [1, 1.01, 1.01, 1, 1, 1],
  },
  PLAYFUL: {
    duration: 700,
    offsets: [0, 0.16, 0.38, 0.58, 0.78, 1],
    x: [0, -5, 5, -3, 3, 0],
    y: [0, -3, -4, 0, 0, 0],
    rot: [0, -2.6, 2.6, -1.6, 1.1, 0],
    scale: [1, 1.02, 1.02, 1.01, 1, 1],
  },
  HELLO: {
    duration: 840,
    offsets: [0, 0.14, 0.34, 0.54, 0.74, 0.9, 1],
    x: [0, -8, 8, -5, 4, -2, 0],
    y: [0, -4, -5, -1, -2, 0, 0],
    rot: [0, -3.2, 3.2, -2.1, 1.4, -0.6, 0],
    scale: [1, 1.03, 1.03, 1.02, 1.01, 1, 1],
  },
};

interface BeatWeight {
  id: string;
  weight: number;
  cooldownMs?: number;
}

const CURIOUS_BEATS: BeatWeight[] = [
  { id: 'blink', weight: 40 },
  { id: 'focus', weight: 14 },
  { id: 'smile', weight: 19 },
  { id: 'delight', weight: 8, cooldownMs: 7000 },
  { id: 'rest', weight: 6, cooldownMs: 12000 },
  { id: 'shake', weight: 6, cooldownMs: 9000 },
  { id: 'hold', weight: 7 },
];

const CONTENT_BEATS: BeatWeight[] = [
  { id: 'blink', weight: 36 },
  { id: 'glance', weight: 18 },
  { id: 'delight', weight: 12, cooldownMs: 7000 },
  { id: 'rest', weight: 9, cooldownMs: 12000 },
  { id: 'shake', weight: 8, cooldownMs: 9000 },
  { id: 'hold', weight: 17 },
];

function rand(min: number, max: number): number {
  return Math.round(min + Math.random() * (max - min));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

export function Mascot({ size = 148, className, onClick }: MascotProps) {
  const layerRefs = useRef<Array<HTMLImageElement | null>>([]);
  const motionRef = useRef<HTMLDivElement | null>(null);
  const greetRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    let mounted = true;
    let loopTimer = 0;
    let fadeTimer = 0;
    let sleepTimers: number[] = [];
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

    const a = {
      current: 1,
      hasBase: false,
      token: 0,
      mood: 'CURIOUS' as Mood,
      lastAction: '',
      lastShake: -1e9,
      lastRest: -1e9,
      lastDelight: -1e9,
      hidden: false,
      reduced: reduce,
    };

    const layerEl = (id: number) => layerRefs.current[id - 1];

    const settleOn = (id: number) => {
      if (fadeTimer) {
        window.clearTimeout(fadeTimer);
        fadeTimer = 0;
      }
      a.hasBase = true;
      layerRefs.current.forEach((el, index) => {
        if (!el) return;
        const on = index === id - 1;
        el.style.transition = 'none';
        el.style.zIndex = on ? '2' : '1';
        el.style.opacity = on ? '1' : '0';
      });
    };

    const showFrame = (id: number, fadeMs: number) => {
      a.current = id;
      const fade = a.reduced ? Math.min(fadeMs, 80) : fadeMs;
      if (!a.hasBase || fade <= 0) {
        settleOn(id);
        return;
      }
      const el = layerEl(id);
      if (!el) return;
      const from = Number(window.getComputedStyle(el).opacity) || 0;
      if (from >= 0.999) {
        settleOn(id);
        return;
      }
      if (fadeTimer) {
        window.clearTimeout(fadeTimer);
        fadeTimer = 0;
      }
      // Keep the previous frame fully opaque underneath; fade the next one in on top.
      el.style.transition = 'none';
      el.style.opacity = String(from);
      el.style.zIndex = '2';
      void el.offsetWidth;
      el.style.transition = `opacity ${fade}ms linear`;
      el.style.opacity = '1';
      fadeTimer = window.setTimeout(() => {
        fadeTimer = 0;
        if (a.current === id && mounted) settleOn(id);
      }, fade + 24);
    };

    const playShake = (kind: ShakeKind) => {
      if (a.reduced) return;
      const el = motionRef.current;
      if (!el || typeof el.animate !== 'function') return;
      const curve = SHAKES[kind];
      const frames = curve.offsets.map((offset, i) => ({
        offset,
        transform: `translate(${curve.x[i]}px, ${curve.y[i]}px) rotate(${curve.rot[i]}deg) scale(${curve.scale[i]})`,
      }));
      try {
        el.getAnimations().forEach((anim) => {
          if (anim.id === 'mascot-shake') anim.cancel();
        });
        el.animate(frames, { duration: curve.duration, easing: 'linear', id: 'mascot-shake' });
      } catch {
        /* WAAPI not available */
      }
    };

    const wait = (ms: number) =>
      new Promise<void>((resolve) => {
        const timer = window.setTimeout(() => {
          sleepTimers = sleepTimers.filter((t) => t !== timer);
          resolve();
        }, ms);
        sleepTimers.push(timer);
      });

    const runSteps = async (steps: Step[], myToken: number): Promise<boolean> => {
      for (let i = 0; i < steps.length; i++) {
        if (!mounted || myToken !== a.token) return false;
        const step = steps[i];
        const isLast = i === steps.length - 1;
        const fade = isLast ? step.fadeMs : Math.min(step.fadeMs, Math.max(0, step.holdMs - 16));
        showFrame(step.frame, fade);
        if (step.shake) playShake(step.shake);
        if (step.holdMs > 0) {
          await wait(step.holdMs);
          if (!mounted || myToken !== a.token) return false;
        }
      }
      return myToken === a.token;
    };

    const scheduleNext = (min: number, max: number) => {
      if (loopTimer) window.clearTimeout(loopTimer);
      loopTimer = 0;
      if (!mounted || a.hidden) return;
      let delay = rand(min, max);
      if (Math.random() < 0.12) delay += rand(1200, 2600);
      loopTimer = window.setTimeout(() => {
        loopTimer = 0;
        runNextBeat();
      }, delay);
    };

    const runAction = (steps: Step[], endMood: Mood, nextMin: number, nextMax: number) => {
      a.token += 1;
      const myToken = a.token;
      void (async () => {
        if (!(await runSteps(steps, myToken))) return;
        a.mood = endMood;
        scheduleNext(nextMin, nextMax);
      })();
    };

    const blinkSteps = (returnFrame: number, slow: boolean, double: boolean): Step[] => {
      const scale = slow ? 1.5 : 1;
      const fade = () => Math.round(rand(60, 85) * scale);
      const beat = (): Step[] => {
        const f = fade();
        return [
          { frame: 2, holdMs: Math.round(rand(55, 80) * scale), fadeMs: f },
          { frame: 1, holdMs: Math.round(rand(45, 75) * scale), fadeMs: Math.round(f * 0.8) },
          { frame: 2, holdMs: Math.round(rand(65, 95) * scale), fadeMs: Math.round(f * 0.9) },
          { frame: returnFrame, holdMs: 0, fadeMs: Math.round(rand(80, 120) * scale) },
        ];
      };
      const steps = beat();
      if (double) {
        const closeFade = steps[3].fadeMs;
        steps[3] = { ...steps[3], holdMs: Math.max(rand(110, 170), closeFade + 30) };
        steps.push(...beat());
      }
      return steps;
    };

    const buildAction = (action: string): Beat => {
      const fromCurious = a.mood === 'CURIOUS';
      switch (action) {
        case 'blink': {
          const slow = Math.random() < 0.22;
          const double = !slow && Math.random() < 0.18;
          return {
            steps: blinkSteps(MOOD_BASE[a.mood], slow, double),
            endMood: a.mood,
            nextMin: double ? 1800 : 1400,
            nextMax: double ? 3200 : 3800,
          };
        }
        case 'focus':
          return {
            steps: [
              { frame: 6, holdMs: rand(170, 300), fadeMs: 110 },
              { frame: 7, holdMs: 0, fadeMs: rand(170, 230) },
            ],
            endMood: 'CURIOUS',
            nextMin: 1200,
            nextMax: 3000,
          };
        case 'smile':
          return {
            steps: [
              { frame: 6, holdMs: rand(100, 150), fadeMs: 100 },
              { frame: 2, holdMs: rand(90, 130), fadeMs: 100 },
              { frame: 5, holdMs: 0, fadeMs: rand(220, 300) },
            ],
            endMood: 'CONTENT',
            nextMin: 1900,
            nextMax: 4400,
          };
        case 'glance':
          return {
            steps: [
              { frame: 2, holdMs: rand(100, 140), fadeMs: 110 },
              { frame: 6, holdMs: rand(130, 210), fadeMs: 110 },
              { frame: 7, holdMs: 0, fadeMs: rand(190, 260) },
            ],
            endMood: 'CURIOUS',
            nextMin: 1500,
            nextMax: 3600,
          };
        case 'delight': {
          const withShake = Math.random() < 0.55;
          return {
            steps: [
              { frame: fromCurious ? 2 : 4, holdMs: rand(100, 150), fadeMs: 110 },
              { frame: 3, holdMs: rand(180, 260), fadeMs: 140, shake: withShake ? 'GENTLE' : undefined },
              { frame: 4, holdMs: rand(130, 190), fadeMs: 120 },
              { frame: 5, holdMs: rand(800, 1400), fadeMs: 230 },
            ],
            endMood: 'CONTENT',
            nextMin: 2100,
            nextMax: 4400,
          };
        }
        case 'rest':
          return {
            steps: [
              { frame: 2, holdMs: rand(110, 160), fadeMs: 130 },
              { frame: 1, holdMs: rand(1500, 3000), fadeMs: 160 },
              { frame: 2, holdMs: rand(130, 180), fadeMs: 140 },
              { frame: 6, holdMs: rand(150, 220), fadeMs: 130 },
              { frame: 7, holdMs: 0, fadeMs: rand(220, 300) },
            ],
            endMood: 'CURIOUS',
            nextMin: 1700,
            nextMax: 3800,
          };
        case 'shake': {
          return {
            steps: fromCurious
              ? [
                  { frame: 2, holdMs: rand(80, 110), fadeMs: 90 },
                  { frame: 5, holdMs: rand(110, 160), fadeMs: 120 },
                  { frame: 3, holdMs: rand(200, 260), fadeMs: 140, shake: 'GENTLE' },
                  { frame: 4, holdMs: rand(140, 190), fadeMs: 120 },
                  { frame: 5, holdMs: rand(500, 700), fadeMs: 200 },
                  { frame: 6, holdMs: rand(120, 170), fadeMs: 130 },
                  { frame: 7, holdMs: 0, fadeMs: rand(200, 280) },
                ]
              : [
                  { frame: 4, holdMs: rand(120, 170), fadeMs: 130 },
                  { frame: 3, holdMs: rand(200, 260), fadeMs: 140, shake: 'GENTLE' },
                  { frame: 4, holdMs: rand(140, 190), fadeMs: 120 },
                  { frame: 5, holdMs: rand(500, 700), fadeMs: 200 },
                ],
            endMood: fromCurious ? 'CURIOUS' : 'CONTENT',
            nextMin: 1900,
            nextMax: 3900,
          };
        }
        default:
          return { steps: [], endMood: a.mood, nextMin: 1200, nextMax: 2400 };
      }
    };

    const lastCooldown = (action: string) => {
      if (action === 'shake') return a.lastShake;
      if (action === 'rest') return a.lastRest;
      if (action === 'delight') return a.lastDelight;
      return -1e9;
    };

    const pickBeat = (): string => {
      const table = a.mood === 'CURIOUS' ? CURIOUS_BEATS : CONTENT_BEATS;
      const now = Date.now();
      let total = 0;
      const weights = table.map((item) => {
        let weight = item.weight;
        if (item.id === a.lastAction) {
          weight *= item.id === 'blink' ? 0.35 : item.id === 'hold' ? 0.2 : 0.55;
        }
        if (item.cooldownMs && now - lastCooldown(item.id) < item.cooldownMs) weight = 0;
        total += weight;
        return { id: item.id, weight };
      });
      if (total <= 0) return 'blink';
      let roll = Math.random() * total;
      for (const item of weights) {
        roll -= item.weight;
        if (roll <= 0) return item.id;
      }
      return 'blink';
    };

    const runNextBeat = () => {
      if (!mounted || a.hidden) return;
      const action = pickBeat();
      a.lastAction = action;
      if (action === 'hold') {
        scheduleNext(1100, 2400);
        return;
      }
      const now = Date.now();
      if (action === 'shake') a.lastShake = now;
      if (action === 'rest') a.lastRest = now;
      if (action === 'delight') a.lastDelight = now;
      const beat = buildAction(action);
      if (beat.steps.length === 0) {
        scheduleNext(beat.nextMin, beat.nextMax);
        return;
      }
      runAction(beat.steps, beat.endMood, beat.nextMin, beat.nextMax);
    };

    const pathToBase = (target: number, from: number): Step[] => {
      if (from === target) return [];
      const queue: number[][] = [[from]];
      const seen = new Set<number>([from]);
      while (queue.length) {
        const path = queue.shift()!;
        for (const next of EDGES[path[path.length - 1]] || []) {
          if (seen.has(next)) continue;
          seen.add(next);
          const nextPath = [...path, next];
          if (next === target) {
            return nextPath.slice(1).map((frame, index) => {
              const isLast = index === nextPath.length - 2;
              return {
                frame,
                holdMs: isLast ? 0 : rand(100, 170),
                fadeMs: isLast ? rand(200, 280) : rand(110, 160),
              };
            });
          }
          queue.push(nextPath);
        }
      }
      return [{ frame: target, holdMs: 0, fadeMs: 240 }];
    };

    const moveToMoodBase = (min: number, max: number) => {
      const steps = pathToBase(MOOD_BASE[a.mood], a.current);
      if (steps.length === 0) {
        scheduleNext(min, max);
        return;
      }
      runAction(steps, a.mood, min, max);
    };

    greetRef.current = () => {
      if (!mounted || a.hidden || a.reduced) return;
      const fromContent = a.mood === 'CONTENT';
      const steps: Step[] = fromContent
        ? [
            { frame: 2, holdMs: rand(80, 110), fadeMs: 90 },
            { frame: 3, holdMs: rand(180, 240), fadeMs: 140, shake: 'HELLO' },
            { frame: 4, holdMs: rand(140, 190), fadeMs: 120 },
            { frame: 5, holdMs: rand(650, 850), fadeMs: 220 },
          ]
        : [
            { frame: 2, holdMs: rand(90, 120), fadeMs: 90 },
            { frame: 3, holdMs: rand(190, 250), fadeMs: 140, shake: 'HELLO' },
            { frame: 4, holdMs: rand(140, 190), fadeMs: 120 },
            { frame: 5, holdMs: rand(650, 850), fadeMs: 220 },
            { frame: 6, holdMs: rand(130, 180), fadeMs: 130 },
            { frame: 7, holdMs: 0, fadeMs: rand(220, 300) },
          ];
      runAction(steps, fromContent ? 'CONTENT' : 'CURIOUS', 1500, 2600);
    };

    const onVisibility = () => {
      if (!mounted || a.reduced) return;
      if (document.hidden) {
        a.hidden = true;
        a.token += 1;
        if (loopTimer) window.clearTimeout(loopTimer);
        loopTimer = 0;
      } else if (a.hidden) {
        a.hidden = false;
        moveToMoodBase(1000, 1900);
      }
    };

    // Start on the rest frame, then run the short waking intro.
    settleOn(1);
    if (!a.reduced) {
      a.token += 1;
      const myToken = a.token;
      void (async () => {
        const intro: Step[] = [
          { frame: 1, holdMs: 520, fadeMs: 0 },
          { frame: 2, holdMs: 180, fadeMs: 180 },
          { frame: 6, holdMs: 220, fadeMs: 190 },
          { frame: 7, holdMs: 0, fadeMs: 300 },
        ];
        if (!(await runSteps(intro, myToken))) return;
        a.mood = 'CURIOUS';
        scheduleNext(1500, 2800);
      })();
      document.addEventListener('visibilitychange', onVisibility);
    }

    return () => {
      mounted = false;
      a.token += 1;
      if (loopTimer) window.clearTimeout(loopTimer);
      if (fadeTimer) window.clearTimeout(fadeTimer);
      for (const timer of sleepTimers) window.clearTimeout(timer);
      sleepTimers = [];
      document.removeEventListener('visibilitychange', onVisibility);
      greetRef.current = null;
    };
  }, []);

  return (
    <button
      type="button"
      onClick={() => {
        onClick?.();
        greetRef.current?.();
      }}
      aria-label="Vyme mascot"
      className={cn('relative inline-flex shrink-0 items-center justify-center outline-none select-none', className)}
      style={{ width: size, height: size }}
    >
      <span
        className="pointer-events-none absolute rounded-full opacity-50 blur-2xl"
        style={{
          width: size * 0.72,
          height: size * 0.72,
          background: 'radial-gradient(circle, rgba(255,255,255,0.22) 0%, rgba(255,255,255,0) 70%)',
        }}
      />
      <div className="mascot-float pointer-events-none relative h-full w-full">
        <div className="mascot-breathe pointer-events-none relative h-full w-full">
          <div ref={motionRef} className="pointer-events-none relative h-full w-full" style={{ transformOrigin: '50% 84%' }}>
            {FRAMES.map((f) => (
              <img
                key={f.id}
                ref={(el) => {
                  layerRefs.current[f.id - 1] = el;
                }}
                src={`/mascot/mascot_frame_${f.id}.webp`}
                alt=""
                draggable={false}
                decoding="async"
                className="pointer-events-none absolute inset-0 h-full w-full select-none object-contain"
                style={{
                  opacity: f.id === 1 ? 1 : 0,
                  zIndex: f.id === 1 ? 2 : 1,
                  transformOrigin: '0 0',
                  transform: `translate(${f.tx}%, ${f.ty}%) scale(${f.scaleX}, ${f.scaleY})`,
                  willChange: 'opacity',
                }}
              />
            ))}
          </div>
        </div>
      </div>
    </button>
  );
}
