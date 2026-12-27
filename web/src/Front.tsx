import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { foilScene, type Scene } from './foil';
import { Roll, share } from './Sheet';

const TOTAL = 10_000_000n;
const HOLDERS = [
  { id: 'Ada', shares: 5_200_000n },
  { id: 'Ben', shares: 2_900_000n },
  { id: 'Chidi', shares: 1_900_000n },
];
const EYES = [
  { id: 'Founder', sees: 'The founder reads every holding.' },
  { id: 'Ada', sees: 'Ada reads one holding, their own.' },
  { id: 'Ben', sees: 'Ben reads one holding, their own.' },
  { id: 'Everyone', sees: 'Everyone else sees who holds shares, never how many.' },
];

export function Front({ start, busy, problem, hasWallet, action }: { start: () => void; busy: boolean; problem: string; hasWallet: boolean; action: string }) {
  const [eyes, setEyes] = useState('Ada');
  const [life, setLife] = useState(0);
  const canvas = useRef<HTMLCanvasElement>(null);
  const press = useRef<HTMLButtonElement>(null);
  const scene = useRef<Scene>(null);
  const opens = (id: string) => eyes === 'Founder' || eyes === id;

  useEffect(() => {
    const made = foilScene(canvas.current!, {
      mood: 'front',
      lobes: [18, 12, 9, 14],
      onMove: ([middle]) => {
        const style = press.current?.style;
        if (!style || !middle) return;
        style.width = style.height = `${middle.r * 2}px`;
        style.transform = `translate(${middle.x - middle.r}px, ${middle.y - middle.r}px)`;
      },
      onPick: (seal) => seal && setEyes((now) => (now === HOLDERS[seal - 1]!.id ? 'Everyone' : HOLDERS[seal - 1]!.id)),
      onLost: () => setLife((n) => n + 1),
    });
    scene.current = made;
    return made.stop;
  }, [life]);
  useEffect(() => scene.current?.lit([busy ? 0.35 : 0, ...HOLDERS.map((h) => (opens(h.id) ? 1 : 0))]), [eyes, busy, life]);
  useEffect(() => scene.current?.gather(busy), [busy, life]);

  const at = EYES.findIndex((e) => e.id === eyes);
  return (
    <main className="front">
      <canvas key={life} ref={canvas} aria-hidden="true" />
      <h1 className="sr">Stub</h1>
      <button ref={press} className="press" onClick={start} disabled={!hasWallet}>
        {busy ? 'Check your wallet' : hasWallet ? action : 'No wallet found'}
      </button>
      <div className="front-copy">
        <h2>Your cap table is nobody else’s business</h2>
        <p>Issue shares on BNB Chain with every holding encrypted. Each holder opens their own stub.</p>
        {!hasWallet && <p>Open this page in a browser with a wallet such as MetaMask or Binance Wallet.</p>}
        <p className="front-problem" role="status">
          {problem}
        </p>
      </div>
      <div className="front-eyes" role="group" aria-label="View the example as">
        <p aria-live="polite">{EYES[at]!.sees}</p>
        <div className="eyes-row" style={{ '--at': at } as CSSProperties}>
          <span className="eyes-mark" />
          {EYES.map((e) => (
            <button key={e.id} aria-pressed={e.id === eyes} onClick={() => setEyes(e.id)}>
              {e.id}
            </button>
          ))}
        </div>
      </div>
      <dl className="front-table">
        <div>
          <dt>Example company</dt>
          <dd>{eyes === 'Founder' ? <Roll value={TOTAL} /> : 'Sealed'}</dd>
          <dd className="note">shares issued</dd>
        </div>
        {HOLDERS.map((h) => (
          <div key={h.id} className={opens(h.id) ? 'lit' : ''}>
            <dt>{h.id}</dt>
            <dd>{opens(h.id) ? <Roll value={h.shares} /> : 'Sealed'}</dd>
            <dd className="note">{eyes === 'Founder' ? share(h.shares, TOTAL) : opens(h.id) ? 'shares' : 'holds shares'}</dd>
          </div>
        ))}
      </dl>
    </main>
  );
}
