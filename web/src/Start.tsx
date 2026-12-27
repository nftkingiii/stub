import { useEffect, useId, useRef, useState, type PointerEvent } from 'react';
import { parseEventLogs, type Address } from 'viem';
import { companyAbi, registryAbi } from './abi';
import { REGISTRY, reader, seal, send, type Session } from './chain';
import { count, parsePercent, parseShares, partOf } from './company';
import { foilScene, type Scene } from './foil';
import { Form, Line, Outcome, Progress, toast, useTask } from './ui';

const LIMIT = 1_000_000_000_000n;
const PRESETS = [
  ['1M', 1_000_000n],
  ['10M', 10_000_000n],
  ['100M', 100_000_000n],
] as const;
const CREATE = ['Create the company', 'Let your wallet hold shares', 'Encrypt your shares', 'Record your certificate'] as const;
const codeFrom = (name: string) => (name.normalize('NFD').replace(/\p{M}/gu, '').toUpperCase().match(/[A-Z0-9]+/)?.[0] ?? '').slice(0, 5);

/** One glass card for what makes a company: three public facts and the founder's own sealed shares. Each seal behind it lights when its line is ready. */
export function Start({ me, open, onBack }: { me: Session; open: (a: Address) => void; onBack?: () => void }) {
  const [name, setName] = useState('');
  const [typed, setTyped] = useState<string | null>(null);
  const [authorised, setAuthorised] = useState('10,000,000');
  const [stake, setStake] = useState('80');
  const [life, setLife] = useState(0);
  const task = useTask();
  const id = useId();
  const canvas = useRef<HTMLCanvasElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const scene = useRef<Scene>(null);

  const code = typed ?? codeFrom(name);
  const shares = parseShares(authorised);
  const tooMany = shares !== null && shares > LIMIT;
  const percent = parsePercent(stake || '0');
  const badStake = percent === null || percent > 10_000n;
  const own = shares && !badStake ? partOf(shares, percent) : 0n;
  const done = [!!name.trim(), !!code, !!shares && !tooMany && !badStake];
  const ready = done.every(Boolean);
  const lit = done.map(Number).join();

  useEffect(() => {
    const made = foilScene(canvas.current!, {
      mood: 'stage',
      lobes: [16, 11, 13],
      pane: () => {
        if (!card.current) return { x: 0, y: 0, w: 0, h: 0, corner: 0 };
        const { left, top, width, height } = card.current.getBoundingClientRect();
        return { x: left + width / 2, y: top + height / 2, w: width / 2, h: height / 2, corner: 32 };
      },
      onLost: () => setLife((n) => n + 1),
    });
    scene.current = made;
    return made.stop;
  }, [life]);
  useEffect(() => scene.current?.lit(lit.split(',').map(Number)), [lit, life]);
  useEffect(() => scene.current?.gather(!!task.busy), [task.busy, life]);

  const shine = (e: PointerEvent) => {
    const box = card.current!.getBoundingClientRect();
    card.current!.style.setProperty('--x', `${e.clientX - box.left}px`);
    card.current!.style.setProperty('--y', `${e.clientY - box.top}px`);
  };
  const create = () =>
    ready &&
    void task.run(CREATE[0], async (step) => {
      const { logs } = await send(me, REGISTRY!, registryAbi, 'create', [name.trim(), code, shares]);
      const company = parseEventLogs({ abi: registryAbi, eventName: 'CompanyCreated', logs })[0]!.args.company;
      if (own) {
        try {
          // A public node can lag a block behind the one that confirmed the company.
          for (let i = 0; i < 20 && !(await reader.getCode({ address: company })); i++) await new Promise((r) => setTimeout(r, 500));
          step(CREATE[1]);
          await send(me, company, companyAbi, 'admit', [me.address, true]);
          step(CREATE[2]);
          const sealed = await seal(me, company, own);
          step(CREATE[3]);
          await send(me, company, companyAbi, 'issue', [me.address, ...sealed]);
        } catch (error) {
          // The company exists, so go there. Its page offers to finish this step.
          console.error(error);
          toast('Company created, but your own shares were not issued yet');
        }
      }
      open(company);
    });

  return (
    <div className="start" onPointerMove={shine}>
      <canvas key={life} ref={canvas} className="ground" aria-hidden="true" />
      <h1>Start a company</h1>
      <div className="glass" ref={card}>
        <Form onSubmit={create}>
          <Line label="Name" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder="Suya Robotics" autoFocus />
          <Line label="Short code" value={code} onChange={(e) => setTyped(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8))} placeholder="SUYA" />
          <Line
            label="Share limit"
            value={authorised}
            onChange={(e) => setAuthorised(e.target.value.replace(/[^\d,]/g, ''))}
            onBlur={() => shares !== null && setAuthorised(count(shares))}
            inputMode="numeric"
            placeholder="10,000,000"
            aria-invalid={tooMany}
            aria-describedby={`${id}h`}
          >
            {PRESETS.map(([label, value]) => (
              <button key={label} type="button" aria-label={`${count(value)} shares`} aria-pressed={shares === value} onClick={() => setAuthorised(count(value))}>
                {label}
              </button>
            ))}
          </Line>
          <Line
            label="Your stake %"
            value={stake}
            onChange={(e) => {
              const text = e.target.value.replace(',', '.').replace('%', '');
              if (!text || parsePercent(text) !== null) setStake(text);
            }}
            inputMode="decimal"
            placeholder="0"
            aria-invalid={badStake}
            aria-describedby={`${id}h`}
            disabled={!!task.busy}
          >
            {['50', '80', '100'].map((p) => (
              <button key={p} type="button" aria-pressed={stake === p} onClick={() => setStake(p)}>
                {p}%
              </button>
            ))}
          </Line>
          {task.busy ? (
            <Progress steps={own ? CREATE : CREATE.slice(0, 1)} now={task.busy} />
          ) : (
            <p className={`glass-note ${tooMany || badStake ? 'bad' : ''}`} id={`${id}h`}>
              {tooMany
                ? 'The limit is one trillion shares.'
                : badStake
                  ? 'Your stake is a percentage from 0 to 100.'
                  : own
                    ? `You get ${count(own)} shares, sealed. ${own === shares ? 'That is all of them, so none are left to issue.' : `${count(shares! - own)} belong to nobody until you issue them.`} The name, code and limit are public.`
                    : 'You start with no shares. The company would be yours to run, but the shares belong to nobody until you issue them.'}
            </p>
          )}
          <button className="primary" disabled={!ready || !!task.busy}>
            {task.busy ? 'Creating…' : 'Create company'}
          </button>
          {task.failure && <Outcome task={task} />}
        </Form>
      </div>
      {onBack && (
        <button className="quiet back" onClick={onBack} disabled={!!task.busy}>
          Back to companies
        </button>
      )}
    </div>
  );
}
