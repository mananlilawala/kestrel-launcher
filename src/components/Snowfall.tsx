import { memo } from "react";

const FLAKES = Array.from({ length: 28 }, (_, i) => {
  const left = ((i * 37 + 11) % 98) + 1;
  const size = 2.5 + ((i * 7) % 4);
  const duration = 11 + ((i * 5) % 12);
  const delay = -((i * 1.9) % 14);
  const opacity = 0.25 + ((i * 3) % 5) * 0.1;
  const drift = ((i % 2 === 0 ? 1 : -1) * (14 + (i % 5) * 6));
  return { id: i, left, size, duration, delay, opacity, drift };
});

export const Snowfall = memo(function Snowfall() {
  return (
    <div className="snowfall-layer" aria-hidden="true">
      {FLAKES.map((f) => (
        <span
          key={f.id}
          className="snowflake"
          style={
            {
              left: `${f.left}%`,
              width: `${f.size}px`,
              height: `${f.size}px`,
              opacity: f.opacity,
              animationDuration: `${f.duration}s`,
              animationDelay: `${f.delay}s`,
              "--snow-drift": `${f.drift}px`,
            } as React.CSSProperties
          }
        />
      ))}
    </div>
  );
});
