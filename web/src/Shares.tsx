import { useState, type CSSProperties } from 'react';
import { getAddress, isAddress, type Address } from 'viem';
import { companyAbi } from './abi';
import type { PageProps } from './App';
import { seal, send } from './chain';
import { STAGE, count, day, parseShares, short } from './company';
import { Paper, Roll, Sheet, share } from './Sheet';
import { Form, Icon, Line, Outcome, Percent, Pop, Progress, Sealed, Who, useTask } from './ui';

type Target = { to?: Address; name?: string };

export function Shares(props: PageProps) {
  const { me, company, secrets, names } = props;
  const reading = useTask(undefined, me.address);
  const [issuing, setIssuing] = useState<Target | null>(null);
  const [sending, setSending] = useState(false);
  const holds = company.holders.some((h) => h.address === me.address);
  const total = company.holders.length ? secrets.values.get(company.total) : 0n;
  const frozen = company.offer.stage >= STAGE.offered;
  const mine = [company.total, ...company.holders.map((h) => h.balance), ...company.certificates.map((c) => c.shares)].filter((h) => company.readable.has(h));
  const unread = mine.some((h) => !secrets.values.has(h));
  const readMine = () => reading.run('Opening', async () => void (await secrets.read(company.address, mine)));
  const nameFor = (a: Address) => names.nameOf(a) || (a === me.address ? 'You' : short(a));
  // Unissued shares are not the owner's. Say so before a sale, not after.
  const empty = company.isOwner && !holds && company.holders.length > 0;

  return (
    <>
      <div className="title">
        <h1>{company.name}</h1>
        <div className="actions">
          {unread && (
            <button className="quiet" disabled={!!reading.busy} onClick={readMine}>
              {reading.busy ? 'Opening…' : 'Open my numbers'}
            </button>
          )}
          {!unread && mine.length > 0 && (
            <button className="quiet" onClick={() => secrets.hide(mine)}>
              Hide my numbers
            </button>
          )}
          {company.isOwner && company.holders.length > 0 && (
            <button className="primary" disabled={frozen} onClick={() => setIssuing({})}>
              Issue shares
            </button>
          )}
          {holds && (
            <button className={company.isOwner ? 'quiet' : 'primary'} disabled={frozen} onClick={() => setSending(true)}>
              Send shares
            </button>
          )}
        </div>
      </div>
      {reading.failure && <Outcome task={reading} />}
      {empty && (
        <div className="banner with-action">
          <p>
            <b>You hold no shares yourself.</b> Shares you have not issued belong to nobody, so you would not be paid if the company were sold.
          </p>
          {!frozen && (
            <button className="quiet" onClick={() => setIssuing({ to: me.address, name: names.nameOf(me.address) })}>
              Issue some to me
            </button>
          )}
        </div>
      )}
      {frozen && <p className="banner">Shares are frozen while an offer is open.</p>}

      {company.holders.length ? (
        <Sheet
          label={`${company.name} by holder`}
          total={total}
          onOpen={reading.busy ? undefined : readMine}
          rows={company.holders.map((h) => ({
            key: h.address,
            name: nameFor(h.address),
            sub: h.address === me.address && names.nameOf(h.address) ? 'You' : short(h.address),
            value: secrets.values.get(h.balance),
            readable: company.readable.has(h.balance),
            me: h.address === me.address,
          }))}
        />
      ) : (
        <Paper className="empty-sheet" label="No shares yet" stamps={[{ seed: company.address, lit: false }]}>
          <div className="cell">
            <div className="cell-top">
              <div>
                <b>No shares yet</b>
                <span>{company.isOwner ? 'The first holder’s stub will appear here.' : 'The owner has not issued any shares.'}</span>
              </div>
            </div>
            {company.isOwner && (
              <div className="cell-end">
                <button className="primary" onClick={() => setIssuing({})}>
                  Issue the first shares
                </button>
              </div>
            )}
          </div>
        </Paper>
      )}

      <dl className="facts">
        <div>
          <dt>Issued</dt>
          <dd>{total !== undefined ? <Roll value={total} /> : 'Sealed'}</dd>
        </div>
        <div>
          <dt>Not issued yet</dt>
          <dd>{total !== undefined ? <Roll value={company.authorised - total} /> : 'Sealed'}</dd>
        </div>
        <div>
          <dt>Share limit</dt>
          <dd>{count(company.authorised)}</dd>
        </div>
        <div>
          <dt>Holders</dt>
          <dd>{company.holders.length}</dd>
        </div>
      </dl>

      {company.holders.length > 0 && (
        <div className="ledger">
          <section className="panel">
            <h2>Holders</h2>
            <ul className="rows">
              {company.holders.map((h) => {
                const value = secrets.values.get(h.balance);
                return (
                  <li key={h.address}>
                    <Who address={h.address} name={names.nameOf(h.address)} me={h.address === me.address} />
                    <span className="num">
                      <Sealed value={value} readable={company.readable.has(h.balance)} />
                      {value !== undefined && !!total && <small>{share(value, total)}</small>}
                    </span>
                    {company.isOwner && !frozen && (
                      <button className="more" aria-label={`Issue more to ${nameFor(h.address)}`} title="Issue more" onClick={() => setIssuing({ to: h.address, name: names.nameOf(h.address) })}>
                        <Icon name="plus" />
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
          <section className="panel">
            <h2>Certificates</h2>
            <ol className="rows">
              {company.certificates
                .map((c, i) => (
                  <li key={i}>
                    <span className="cert">
                      <b>No. {i + 1}</b>
                      <small>
                        {nameFor(c.holder)}, {day(c.issuedAt)}
                      </small>
                    </span>
                    <span className="num">
                      <Sealed value={secrets.values.get(c.shares)} readable={company.readable.has(c.shares)} />
                    </span>
                  </li>
                ))
                .reverse()}
            </ol>
          </section>
        </div>
      )}
      {issuing && <Issue {...props} total={total} target={issuing} close={() => setIssuing(null)} />}
      {sending && <Transfer {...props} close={() => setSending(false)} />}
    </>
  );
}

/** The stub as it will look, drawn while you type. */
function Preview({ to, name, amount, whole, note, ready }: { to: string; name: string; amount: bigint | null; whole?: bigint; note: string; ready: boolean }) {
  const text = amount ? count(amount) : '0';
  return (
    <Paper className="preview" label="Preview" stamps={[{ seed: isAddress(to) ? to : 'blank', lit: ready }]}>
      <div className="cell">
        <div className="cell-top">
          <div>
            <b>{name || (isAddress(to) ? short(to) : 'New stub')}</b>
            <span>{note}</span>
          </div>
        </div>
        <div className="cell-end">
          <strong style={{ '--len': Math.max(text.length, 7) } as CSSProperties}>{text}</strong>
          <span>{amount && whole ? `${share(amount, whole)} of the limit` : 'shares'}</span>
        </div>
      </div>
    </Paper>
  );
}

const badAddress = (text: string) => !!text.trim() && !isAddress(text.trim());
const digits = (text: string) => text.replace(/[^\d,]/g, '');

const ISSUE = ['Admit the wallet', 'Encrypt the amount', 'Record the certificate'] as const;

function Issue({ me, company, secrets, names, refresh, total, target, close }: PageProps & { total?: bigint; target: Target; close: () => void }) {
  const task = useTask(refresh);
  const [to, setTo] = useState<string>(target.to ?? '');
  const [name, setName] = useState(target.name ?? '');
  const [shares, setShares] = useState('');
  const amount = parseShares(shares);
  const room = total === undefined ? undefined : company.authorised - total;
  const over = amount !== null && amount > (room ?? company.authorised);
  const wrong = badAddress(to);
  const ready = isAddress(to.trim()) && amount !== null && amount > 0n && !over;
  const known = company.holders.some((h) => h.address.toLowerCase() === to.trim().toLowerCase());

  const submit = async () => {
    if (!ready) return;
    const ok = await task.run(known ? ISSUE[1] : ISSUE[0], async (step) => {
      const holder = getAddress(to.trim());
      if (!known) await send(me, company.address, companyAbi, 'admit', [holder, true]);
      step(ISSUE[1]);
      const sealed = await seal(me, company.address, amount!);
      step(ISSUE[2]);
      await send(me, company.address, companyAbi, 'issue', [holder, ...sealed]);
      if (name.trim()) names.rename(holder, name);
      return room === undefined ? 'Certificate recorded. Open your numbers to check it' : 'Certificate issued';
    });
    if (ok) close();
  };
  const fill = (address: Address) => {
    setTo(address);
    setName(names.nameOf(address));
  };

  return (
    <Pop title="Issue shares" onClose={close}>
      <div className="pop-split">
        <Preview to={to.trim()} name={name.trim()} amount={amount} whole={company.authorised} note={company.name} ready={ready} />
        <Form onSubmit={submit}>
          <Line label="Wallet" value={to} onChange={(e) => setTo(e.target.value)} placeholder="0x…" aria-invalid={wrong} disabled={!!task.busy}>
            {!to && (
              <button type="button" onClick={() => fill(me.address)}>
                Use mine
              </button>
            )}
          </Line>
          <Line label="Name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Ada" disabled={!!task.busy} />
          <Line label="Shares" value={shares} onChange={(e) => setShares(digits(e.target.value))} onBlur={() => amount !== null && setShares(count(amount))} inputMode="numeric" placeholder="1,000,000" aria-invalid={over} disabled={!!task.busy}>
            {!!room &&
              ([[10n, '10%'], [25n, '25%'], [100n, 'All left']] as const).map(([part, label]) => {
                const value = part === 100n ? room : (company.authorised * part) / 100n;
                return (
                  value > 0n && value <= room && (
                    <button key={label} type="button" aria-pressed={amount === value} onClick={() => setShares(count(value))}>
                      {label}
                    </button>
                  )
                );
              })}
            <Percent label="Percent of the share limit" whole={company.authorised} amount={amount} onAmount={(n) => setShares(n ? count(n) : '')} disabled={!!task.busy} />
          </Line>
          {task.busy ? (
            <Progress steps={known ? ISSUE.slice(1) : ISSUE} now={task.busy} />
          ) : (
            <p className={`glass-note ${wrong || over ? 'bad' : ''}`}>
              {wrong
                ? 'That is not a wallet address.'
                : over
                  ? `Too many. ${count(room ?? company.authorised)} can still be issued.`
                  : room === undefined
                    ? 'The amount is encrypted in this browser. Past the limit, it is recorded as zero.'
                    : 'The amount is encrypted in this browser. The name never leaves it.'}
            </p>
          )}
          <button className="primary" disabled={!ready || !!task.busy}>
            {task.busy ? 'Issuing…' : 'Issue shares'}
          </button>
          {task.failure && <Outcome task={task} />}
        </Form>
      </div>
    </Pop>
  );
}

const SEND = ['Check your holding', 'Encrypt the amount', 'Send'] as const;

function Transfer({ me, company, secrets, names, refresh, close }: PageProps & { close: () => void }) {
  const task = useTask(refresh);
  const [to, setTo] = useState('');
  const [shares, setShares] = useState('');
  const amount = parseShares(shares);
  const before = company.holders.find((h) => h.address === me.address)!.balance;
  const held = secrets.values.get(before);
  const over = amount !== null && held !== undefined && amount > held;
  const wrong = badAddress(to);
  const others = company.holders.filter((h) => h.address !== me.address).slice(0, 3);
  const ready = isAddress(to.trim()) && amount !== null && amount > 0n && !over;
  const submit = async () => {
    if (!ready) return;
    const ok = await task.run(SEND[0], async (step) => {
      const target = getAddress(to.trim());
      const have = held ?? (await secrets.read(company.address, [before])).get(before)!;
      if (amount! > have) throw new Error(`You hold ${count(have)} shares, so nothing was sent.`);
      step(SEND[1]);
      const sealed = await seal(me, company.address, amount!);
      step(SEND[2]);
      await send(me, company.address, companyAbi, 'confidentialTransfer', [target, ...sealed]);
      return `Sent ${count(amount!)} shares to ${names.nameOf(target) || short(target)}`;
    });
    if (ok) close();
  };
  return (
    <Pop title="Send shares" onClose={close}>
      <div className="pop-split">
        <Preview to={to.trim()} name={isAddress(to.trim()) ? names.nameOf(getAddress(to.trim())) : ''} amount={amount} note="From you" ready={ready} />
        <Form onSubmit={submit}>
          <Line label="To" value={to} onChange={(e) => setTo(e.target.value)} placeholder="0x…" aria-invalid={wrong} disabled={!!task.busy}>
            {!to &&
              others.map((h) => (
                <button key={h.address} type="button" onClick={() => setTo(h.address)}>
                  {names.nameOf(h.address) || short(h.address)}
                </button>
              ))}
          </Line>
          <Line label="Shares" value={shares} onChange={(e) => setShares(digits(e.target.value))} onBlur={() => amount !== null && setShares(count(amount))} inputMode="numeric" placeholder="1,000" aria-invalid={over} disabled={!!task.busy}>
            {held ? (
              <button type="button" aria-pressed={amount === held} onClick={() => setShares(count(held))}>
                All {count(held)}
              </button>
            ) : null}
            {held ? <Percent label="Percent of your shares" whole={held} amount={amount} onAmount={(n) => setShares(n ? count(n) : '')} disabled={!!task.busy} /> : null}
          </Line>
          {task.busy ? (
            <Progress steps={SEND} now={task.busy} />
          ) : (
            <p className={`glass-note ${wrong || over ? 'bad' : ''}`}>
              {wrong ? 'That is not a wallet address.' : over ? `You hold ${count(held!)}.` : 'The company must have admitted this wallet. The amount stays sealed.'}
            </p>
          )}
          <button className="primary" disabled={!ready || !!task.busy}>
            {task.busy ? 'Sending…' : 'Send shares'}
          </button>
          {task.failure && <Outcome task={task} />}
        </Form>
      </div>
    </Pop>
  );
}
