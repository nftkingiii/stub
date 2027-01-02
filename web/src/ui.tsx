import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type PointerEvent, type ReactNode } from 'react';
import type { Address } from 'viem';
import { explain } from './chain';
import { count, parsePercent, partOf, short } from './company';
import { Roll, Seal } from './Sheet';

export const toast = (text: string) => dispatchEvent(new CustomEvent('stub:toast', { detail: text }));

export const copy = (text: string, done: string) =>
  navigator.clipboard.writeText(text).then(
    () => toast(done),
    () => toast('Your browser blocked copying'),
  );
export const copyLink = (done: string) => copy(location.href, done);

export function Toasts() {
  const [text, setText] = useState('');
  useEffect(() => {
    let timer = 0;
    const show = (e: Event) => {
      setText((e as CustomEvent<string>).detail);
      clearTimeout(timer);
      timer = window.setTimeout(() => setText(''), 5000);
    };
    addEventListener('stub:toast', show);
    return () => removeEventListener('stub:toast', show);
  }, []);
  return (
    <div className="toast" role="status">
      {text && <p key={text}>{text}</p>}
    </div>
  );
}

/** One slow action at a time. Success becomes a toast, a failure stays beside the button. */
export function useTask(after?: () => unknown, scope?: string) {
  const [busy, setBusy] = useState('');
  const [failure, setFailure] = useState('');
  const running = useRef(false);
  useEffect(() => setFailure(''), [scope]);
  const run = async (label: string, work: (step: (text: string) => void) => Promise<string | void>) => {
    if (running.current) return false;
    running.current = true;
    setBusy(label);
    setFailure('');
    let ok = true;
    try {
      const done = await work(setBusy);
      if (done) toast(done);
    } catch (error) {
      ok = false;
      console.error(error);
      setFailure(explain(error));
    } finally {
      await after?.();
      running.current = false;
      setBusy('');
    }
    return ok;
  };
  return { busy, failure, run };
}
export type Task = ReturnType<typeof useTask>;

export function Outcome({ task }: { task: Task }) {
  return (
    <p className={`outcome ${task.busy ? 'working' : 'bad'}`} role="status">
      {task.busy || task.failure}
    </p>
  );
}

export function Form({ onSubmit, children }: { onSubmit: () => void; children: ReactNode }) {
  return (
    <form
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        onSubmit();
      }}
    >
      {children}
    </form>
  );
}

/** One line of a glass form: label, input, then any quick choices. */
export function Line({ label, children, ...input }: { label: string; children?: ReactNode } & React.InputHTMLAttributes<HTMLInputElement>) {
  const id = useId();
  return (
    <div className="line">
      <label htmlFor={id}>{label}</label>
      <input id={id} autoComplete="off" spellCheck={false} {...input} />
      {children && <span className="presets">{children}</span>}
    </div>
  );
}

/** A share count that shows its commas while it is typed. */
export function ShareLine({ onText, ...rest }: { onText: (text: string) => void; children?: ReactNode; label: string } & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'onChange'>) {
  const cursor = useRef<{ box: HTMLInputElement; after: number } | null>(null);
  // Adding commas moves the cursor to the end, so put it back behind the same digit.
  useLayoutEffect(() => {
    if (!cursor.current) return;
    const { box, after } = cursor.current;
    cursor.current = null;
    let at = 0;
    for (let seen = 0; at < box.value.length && seen < after; at++) if (box.value[at] !== ',') seen++;
    box.setSelectionRange(at, at);
  });
  return (
    <Line
      {...rest}
      inputMode="numeric"
      onChange={(e) => {
        const box = e.target;
        const digits = box.value.replace(/\D/g, '').slice(0, 15);
        const text = digits && count(BigInt(digits));
        const before = box.value.slice(0, box.selectionStart ?? box.value.length).replace(/\D/g, '').length;
        cursor.current = { box, after: before - (digits.length - text.replace(/\D/g, '').length) };
        onText(text);
      }}
    />
  );
}

/** Type a percentage and get shares, or type shares and see the percentage. */
export function Percent({ whole, amount, onAmount, label, disabled }: { whole: bigint; amount: bigint | null; onAmount: (n: bigint) => void; label: string; disabled?: boolean }) {
  const [typed, setTyped] = useState<string | null>(null);
  const percent = typed === null ? null : parsePercent(typed);
  // Keep what was typed only while it still matches the share count beside it.
  const matches = typed === '' || (percent !== null && partOf(whole, percent) === amount);
  const shown = matches ? typed! : amount && whole ? String(Number((amount * 10_000n) / whole) / 100) : '';
  return (
    <span className="pct">
      <input
        aria-label={label}
        value={shown}
        placeholder="0"
        inputMode="decimal"
        autoComplete="off"
        disabled={disabled}
        onChange={(e) => {
          const text = e.target.value.replace(',', '.');
          const next = parsePercent(text);
          if (text && next === null) return;
          setTyped(text);
          onAmount(next === null ? 0n : partOf(whole, next));
        }}
      />
      <span aria-hidden="true">%</span>
    </span>
  );
}

/** A glass box in the middle of the page for one task. */
export function Pop({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    ref.current?.showModal();
    ref.current?.querySelector<HTMLInputElement>('input:placeholder-shown')?.focus();
  }, []);
  const shine = (e: PointerEvent) => {
    const box = ref.current!.firstElementChild as HTMLElement;
    const at = box.getBoundingClientRect();
    box.style.setProperty('--x', `${e.clientX - at.left}px`);
    box.style.setProperty('--y', `${e.clientY - at.top}px`);
  };
  // A stray click outside should not hide work that is waiting on a wallet.
  const outside = (target: EventTarget) => target === ref.current && !ref.current.querySelector('[data-busy]');
  return (
    <dialog ref={ref} className="pop" aria-label={title} onClose={onClose} onPointerMove={shine} onClick={(e) => outside(e.target) && onClose()}>
      <div className="glass">
        <header>
          <h2>{title}</h2>
          <button className="icon-only" onClick={onClose} aria-label="Close">
            <Icon name="close" />
          </button>
        </header>
        {children}
      </div>
    </dialog>
  );
}

/** Where a slow job has got to. Steps are named by the labels the job reports. */
export function Progress({ steps, now }: { steps: readonly string[]; now: string }) {
  const at = steps.indexOf(now);
  return (
    <ol className="progress" data-busy>
      {steps.map((s, i) => (
        <li key={s} className={i < at ? 'done' : ''} aria-current={i === at ? 'step' : undefined}>
          {s}
        </li>
      ))}
    </ol>
  );
}

/** A number that is open, readable by you, or closed to you. */
export function Sealed({ value, readable, format = count }: { value?: bigint; readable: boolean; format?: (n: bigint) => string }) {
  if (value !== undefined)
    return (
      <span className="open">
        <Roll value={value} format={format} />
      </span>
    );
  return <span className={readable ? 'sealed mine' : 'sealed'}>{readable ? 'Can open' : 'Sealed'}</span>;
}

export function Who({ address, name, me, note }: { address: Address; name: string; me?: boolean; note?: string }) {
  return (
    <span className="who">
      <Seal seed={address} size={36} />
      <span>
        <b>{name || (me ? 'You' : short(address))}</b>
        <small>{note ?? `${short(address)}${me && name ? ', you' : ''}`}</small>
      </span>
    </span>
  );
}

const PATHS = {
  shares: 'M4 5h4v14H4zM11 5h9v4a3 3 0 0 0 0 6v4h-9z',
  access: 'M3 12s3.5-6 9-6 9 6 9 6-3.5 6-9 6-9-6-9-6zM12 9.5a2.5 2.5 0 1 1 0 5 2.5 2.5 0 0 1 0-5z',
  trade: 'M4 8.5h15M15.5 5L19 8.5 15.5 12M20 15.5H5M8.5 12L5 15.5 8.5 19',
  market: 'M4 10l1.5-5h13L20 10M4 10h16M5.5 10v9h13v-9M10 19v-5h4v5',
  sale: 'M4 12V4h8l8 8-8 8zM8.5 7.5v1',
  switch: 'M5 20V5h8v15M13 10h6v10M3 20h18M8 9h2M8 13h2',
  close: 'M6 6l12 12M18 6L6 18',
  plus: 'M12 5v14M5 12h14',
  down: 'M5 9l7 7 7-7',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
  link: 'M10 14a4 4 0 0 0 6 .4l3-3a4 4 0 0 0-5.7-5.7L12 7M14 10a4 4 0 0 0-6-.4l-3 3a4 4 0 0 0 5.7 5.7L12 17',
  search: 'M10.5 4a6.5 6.5 0 1 1 0 13 6.5 6.5 0 0 1 0-13zM15.2 15.2L20 20',
  leave: 'M14 4H5v16h9M10 12h11M17 8l4 4-4 4',
};
export const Icon = ({ name }: { name: keyof typeof PATHS }) => (
  <svg viewBox="0 0 24 24" className="icon" aria-hidden="true">
    <path d={PATHS[name]} />
  </svg>
);
