import { useEffect, useState } from 'react';
import { cn } from '../lib/utils';

interface MascotProps {
  size?: number;
  className?: string;
  onClick?: () => void;
}

const FRAMES = 7;

export function Mascot({ size = 148, className, onClick }: MascotProps) {
  const [frame, setFrame] = useState(1);
  const [float, setFloat] = useState(true);

  useEffect(() => {
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduce) {
      setFrame(1);
      setFloat(false);
      return;
    }
    const timer = window.setInterval(() => {
      setFrame((f) => (f % FRAMES) + 1);
    }, 170);
    return () => window.clearInterval(timer);
  }, []);

  return (
    <button
      type="button"
      onClick={onClick}
      aria-label="Vyme mascot"
      className={cn('relative inline-flex items-center justify-center outline-none select-none', float && 'mascot-float', className)}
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
      <img
        src={`/mascot/mascot_frame_${frame}.png`}
        alt=""
        draggable={false}
        className="relative h-full w-full object-contain drop-shadow-[0_10px_28px_rgba(0,0,0,0.45)]"
      />
    </button>
  );
}
