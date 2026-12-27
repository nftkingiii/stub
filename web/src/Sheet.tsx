import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { count } from './company';
import { foilScene, petals, type Scene } from './foil';

const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Digits settle from left to right when a sealed number opens. */
export function Roll({ value, format = count }: { value: bigint; format?: (n: bigint) => string }) {
  const text = format(value);
  const [shown, setShown] = useState(text);
  useEffect(() => {
    if (reduced()) return setShown(text);
    const start = performance.now();
    let frame = 0;
    const tick = (now: number) => {
      const settled = Math.floor(((now - start) / 520) * text.length);
      setShown(text.replace(/\d/g, (d, i: number) => (i < settled ? d : String(Math.floor(Math.random() * 10)))));
      if (settled < text.length) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [text]);
  return (
    <>
      <span aria-hidden="true">{shown}</span>
      <span className="sr">{text}</span>
    </>
  );
}

const loop = (cx: number, cy: number, r: number, lobes: number, depth: number, phase: number, inner = 0) => {
  let d = '';
  const steps = Math.max(120, lobes * 14);
  for (let i = 0; i <= steps; i++) {
    const t = (i / steps) * Math.PI * 2;
    const q = r * (1 + depth * Math.sin(lobes * t + phase) + inner * Math.sin(lobes * 2 * t - phase));
    d += `${i ? 'L' : 'M'}${(cx + q * Math.cos(t)).toFixed(1)} ${(cy + q * Math.sin(t)).toFixed(1)}`;
  }
  return `${d}Z`;
};

/** An engraved seal drawn from an address, so the same wallet always looks the same. */
export function Seal({ seed, size = 36 }: { seed: string; size?: number }) {
  const lines = useMemo(() => {
    let h = 2166136261;
    for (const c of seed.toLowerCase()) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
    const lobes = 5 + (h % 8);
    const depth = 0.1 + ((h >>> 4) % 10) / 70;
    const twist = 0.25 + ((h >>> 9) % 10) / 14;
    return [44, 37, 30, 23, 16].map((r, i) => loop(50, 50, r, lobes, depth, i * twist, ((h >>> 14) % 5) / 60));
  }, [seed]);
  return (
    <svg className="seal" viewBox="0 0 100 100" width={size} height={size} aria-hidden="true">
      {lines.map((d, i) => (
        <path key={i} d={d} />
      ))}
    </svg>
  );
}

/** The engraved ground behind every page. Drawn once, then left alone. */
export function Ground() {
  const ref = useRef<HTMLCanvasElement>(null);
  const [life, setLife] = useState(0);
  useEffect(() => foilScene(ref.current!, { mood: 'page', lobes: [], onLost: () => setLife((n) => n + 1) }).stop, [life]);
  return <canvas key={life} ref={ref} className="ground" aria-hidden="true" />;
}

export type Stamp = { seed: string; lit: boolean };

/** Certificate paper with one live foil seal per cell. A seal lights up when its number is open. */
export function Paper({ className = '', label, stamps, onPick, children }: { className?: string; label?: string; stamps: Stamp[]; onPick?: (cell: number) => void; children: ReactNode }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const scene = useRef<Scene>(null);
  const [life, setLife] = useState(0);
  const pick = useRef(onPick);
  pick.current = onPick;
  const shapes = stamps.map((s) => petals(s.seed)).join();
  const lit = stamps.map((s) => Number(s.lit)).join();
  useEffect(() => {
    const cells = canvas.current!.nextElementSibling!.children;
    const place = () =>
      Array.from(cells)
        .slice(0, stamps.length)
        .map((el) => {
          const { offsetLeft: x, offsetTop: y, offsetWidth: w, offsetHeight: h } = el as HTMLElement;
          if (w < h * 1.3) return { x: x + w / 2, y: y + h * (h < 320 ? 0.46 : 0.5), r: Math.max(8, Math.min(w * 0.33, h * (h < 320 ? 0.19 : 0.23))) };
          // Tall enough for the number to sit under the seal, otherwise beside it.
          const tall = h > 220;
          const r = Math.min(h * (tall ? 0.27 : 0.34), w * 0.2);
          return { x: x + w - r - Math.max(20, h * 0.14), y: y + h * (tall ? 0.38 : 0.5), r };
        });
    const made = foilScene(canvas.current!, { mood: 'sheet', lobes: shapes.split(',').map(Number), place, onPick: (cell) => pick.current?.(cell), onLost: () => setLife((n) => n + 1) });
    scene.current = made;
    return made.stop;
  }, [shapes, life]);
  useEffect(() => scene.current?.lit(lit.split(',').map(Number)), [shapes, lit, life]);
  return (
    <div className={`paper ${className}`} role={label ? 'group' : undefined} aria-label={label}>
      <canvas key={shapes + life} ref={canvas} aria-hidden="true" />
      <div className="cells">{children}</div>
    </div>
  );
}

export type StubRow = { key: string; name: string; sub: string; value?: bigint; readable: boolean; me?: boolean };

export const share = (part: bigint, whole: bigint) =>
  whole ? `${(Number((part * 10000n) / whole) / 100).toFixed(2).replace(/\.?0+$/, '')}%` : '0%';

/** The whole company as one sheet, perforated into a stub per holder. Stubs you can read are lit. */
export function Sheet({ rows, total, label, onOpen }: { rows: StubRow[]; total?: bigint; label: string; onOpen?: () => void }) {
  const shown = rows.length > 6 ? [...rows].sort((a, b) => Number(!!b.me) - Number(!!a.me)).slice(0, 5) : rows;
  const rest = rows.length - shown.length;
  const scaled = total !== undefined && total > 0n && rows.every((r) => r.value !== undefined);
  const width = (r: StubRow) => (scaled ? Math.max(0.05, Number((r.value! * 1000n) / total!) / 1000) : 1);
  return (
    <figure className="sheet">
      <Paper
        label={label}
        stamps={shown.map((r) => ({ seed: r.key, lit: r.value !== undefined }))}
        onPick={(cell) => shown[cell]?.readable && shown[cell].value === undefined && onOpen?.()}
      >
        {shown.map((r) => (
          <div key={r.key} className={`cell ${r.value !== undefined ? 'lit' : ''}`} style={{ '--w': width(r) } as CSSProperties}>
            <div className="cell-top">
              <div>
                <b>{r.name}</b>
                <span>{r.sub}</span>
              </div>
            </div>
            <div className="cell-end">
              {r.value !== undefined ? (
                <>
                  <strong style={{ '--len': count(r.value).length } as CSSProperties}>
                    <Roll value={r.value} />
                  </strong>
                  <span>{total !== undefined ? share(r.value, total) : 'shares'}</span>
                </>
              ) : (
                r.readable && onOpen ? (
                  <button className="unseal" onClick={onOpen}>
                    Open
                  </button>
                ) : (
                  <span className="shut">Sealed</span>
                )
              )}
            </div>
          </div>
        ))}
        {rest > 0 && (
          <div className="cell" style={{ '--w': 0.6 } as CSSProperties}>
            <div className="cell-end">
              <span className="shut">{rest} more in the list below</span>
            </div>
          </div>
        )}
      </Paper>
      <figcaption>{scaled ? 'Each stub is sized by its real stake. Very small ones are drawn larger so they stay readable.' : 'Stubs are drawn equal, because the real proportions are sealed.'}</figcaption>
    </figure>
  );
}

export type Viewpoint = { id: string; name: string; sees: string; seed: string };

/** Look at the same company through someone else's eyes. */
export function Lens({ people, value, onChange, floating }: { people: Viewpoint[]; value?: string; onChange: (id: string) => void; floating?: boolean }) {
  const at = people.findIndex((p) => p.id === value);
  const active = people[at];
  return (
    <div className={`lens ${floating ? 'floating' : ''}`} role="group" aria-label="View as">
      <p aria-live="polite">
        {active ? (
          <>
            Looking as <b>{active.name}</b>, who {active.sees}
          </>
        ) : (
          'Pick whose eyes to look through'
        )}
      </p>
      <div className="lens-row" style={{ '--n': people.length, '--at': Math.max(at, 0) } as CSSProperties}>
        <span className="lens-mark" hidden={at < 0} />
        {people.map((p) => (
          <button key={p.id} aria-pressed={p.id === value} onClick={() => onChange(p.id)}>
            <Seal seed={p.seed} size={32} />
            <span>{p.name}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
