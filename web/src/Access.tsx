import { useEffect, useState } from 'react';
import { getAddress, isAddress, zeroAddress, type Address } from 'viem';
import { companyAbi } from './abi';
import type { PageProps } from './App';
import { ACL, aclAbi, reader, seal, send } from './chain';
import { count, day, parseShares, short } from './company';
import { Seal } from './Sheet';
import { Form, Line, Outcome, Pop, Progress, Sealed, useTask } from './ui';

type Grant = { viewer?: Address; subject?: Address };

export function Access(props: PageProps) {
  const { me, company, secrets, names } = props;
  const reading = useTask();
  const [opening, setOpening] = useState<Grant | null>(null);
  const [proving, setProving] = useState(false);
  const label = (a: Address) => names.nameOf(a) || (a === me.address ? 'You' : a === company.owner ? 'Owner' : short(a));
  const records = company.views.map((v, i) => ({ ...v, id: i + 1 })).reverse();
  const proofs = company.proofs.map((p, i) => ({ ...p, id: i + 1 })).reverse();
  const given = [
    ...records.filter((v) => v.viewer === me.address).map((v) => v.handle),
    ...proofs.filter((p) => p.viewer === me.address).flatMap((p) => [p.atLeast, p.answer]),
  ].filter((h) => !secrets.values.has(h));
  const current = (v: (typeof records)[number]) =>
    v.handle === (v.subject === zeroAddress ? company.total : company.holders.find((h) => h.address === v.subject)?.balance);
  const holds = company.holders.some((h) => h.address === me.address);

  return (
    <>
      <div className="title">
        <div>
          <h1>Who can look</h1>
          <p className="lede">Foil means they can open that number today.{(company.isOwner || holds) && company.holders.length > 0 && ' Click a dark one to share it.'}{!company.isOwner && !holds && ' Only the owner and the holders can let someone look.'}</p>
        </div>
        <div className="actions">
          {given.length > 0 && (
            <button className="quiet" disabled={!!reading.busy} onClick={() => reading.run('Opening', async () => void (await secrets.read(company.address, given)))}>
              {reading.busy ? 'Opening…' : 'Open what I was given'}
            </button>
          )}
          {holds && (
            <button className="quiet" onClick={() => setProving(true)}>
              Prove a minimum
            </button>
          )}
          {(company.isOwner || holds) && company.holders.length > 0 && (
            <button className="primary" onClick={() => setOpening({})}>
              Open a view
            </button>
          )}
        </div>
      </div>
      {reading.failure && <Outcome task={reading} />}
      {company.holders.length > 0 && <Matrix {...props} label={label} onGrant={setOpening} />}

      <section className="panel">
        <h2>Permissions given</h2>
        {records.length ? (
          <ol className="rows log">
            {records.map((v) => (
              <li key={v.id}>
                <span className="pair">
                  <Seal seed={v.viewer} size={36} />
                  <Seal seed={v.subject === zeroAddress ? company.address : v.subject} size={36} />
                </span>
                <span className="grant">
                  <b>
                    {label(v.viewer)} can read {v.subject === zeroAddress ? 'the total issued' : `${label(v.subject) === 'You' ? 'your' : `${label(v.subject)}’s`} shares`}
                  </b>
                  <small>
                    {v.purpose}. Given by {v.openedBy === me.address ? 'you' : label(v.openedBy)}, {day(v.openedAt)}
                    {current(v) ? '' : '. Covers an older number'}
                  </small>
                </span>
                {company.readable.has(v.handle) && (
                  <span className="num">
                    <Sealed value={secrets.values.get(v.handle)} readable />
                  </span>
                )}
              </li>
            ))}
          </ol>
        ) : (
          <p className="empty">None yet. The owner and each holder can open one.</p>
        )}
      </section>
      <section className="panel">
        <h2>Yes or no proofs</h2>
        {proofs.length ? (
          <ol className="rows log">
            {proofs.map((p) => {
              const answer = secrets.values.get(p.answer);
              const atLeast = secrets.values.get(p.atLeast);
              const whose = p.holder === me.address ? 'You' : label(p.holder);
              const both = [p.atLeast, p.answer];
              return (
                <li key={p.id}>
                  <span className="pair">
                    <Seal seed={p.viewer} size={36} />
                    <Seal seed={p.holder} size={36} />
                  </span>
                  <span className="grant">
                    <b>
                      {answer === undefined || atLeast === undefined
                        ? `${whose} proved a minimum to ${p.viewer === me.address ? 'you' : label(p.viewer)}`
                        : `${answer ? 'Yes' : 'No'}, ${whose === 'You' ? 'you' : whose} ${answer ? 'held' : 'did not hold'} at least ${count(atLeast)} shares`}
                    </b>
                    <small>
                      {p.purpose}. Checked on {day(p.provenAt)}
                    </small>
                  </span>
                  <span className="num">
                    {!company.readable.has(p.answer) ? (
                      <Sealed readable={false} />
                    ) : answer === undefined ? (
                      <button className="quiet" disabled={!!reading.busy} onClick={() => reading.run('Opening', async () => void (await secrets.read(company.address, both)))}>
                        Open
                      </button>
                    ) : (
                      <button className="quiet" onClick={() => secrets.hide(both)}>
                        Hide
                      </button>
                    )}
                  </span>
                </li>
              );
            })}
          </ol>
        ) : (
          <p className="empty">None yet. A holder can prove they own at least some number of shares without showing how many.</p>
        )}
      </section>
      {proving && <Prove {...props} close={() => setProving(false)} />}
      {opening && <OpenView {...props} grant={opening} close={() => setOpening(null)} />}
    </>
  );
}

/** Read from Zama's access contract itself, so it also shows grants made outside Stub to these people. */
function Matrix({ me, company, label, onGrant }: PageProps & { label: (a: Address) => string; onGrant: (g: Grant) => void }) {
  const mayGrant = (row: string) => company.isOwner || row === me.address;
  const people = [...new Set([company.owner, ...company.holders.map((h) => h.address), ...company.views.map((v) => v.viewer), ...company.proofs.map((p) => p.viewer)])].slice(0, 8);
  const numbers = [...company.holders.slice(0, 12).map((h) => ({ id: h.address as string, name: label(h.address), handle: h.balance })), { id: 'total', name: 'Total issued', handle: company.total }];
  const [lit, setLit] = useState<ReadonlySet<string> | null>(null);
  const key = [company.views.length, ...people, ...numbers.map((n) => n.handle)].join();
  useEffect(() => {
    let stop = false;
    Promise.all(
      numbers.flatMap((n) =>
        people.map(async (p) => ((await reader.readContract({ address: ACL, abi: aclAbi, functionName: 'persistAllowed', args: [n.handle, p] })) ? n.id + p : '')),
      ),
    ).then(
      (all) => stop || setLit(new Set(all)),
      () => stop || setLit(null),
    );
    return () => {
      stop = true;
    };
    // `key` stands for the people and handles above. A new view can light a mark without changing either, so views count too.
    // eslint-disable-next-line
  }, [key]);
  return (
    <div className="matrix">
      <table>
        <thead>
          <tr>
            <td />
            {people.map((p) => (
              <th key={p} scope="col">
                <Seal seed={p} size={36} />
                {label(p)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {numbers.map((n) => (
            <tr key={n.id}>
              <th scope="row">{n.id === 'total' ? n.name : `${n.name === 'You' ? 'Your' : `${n.name}’s`} shares`}</th>
              {people.map((p) => (
                <td key={p}>
                  {lit && !lit.has(n.id + p) && mayGrant(n.id) ? (
                    <button
                      className="mark-dark give"
                      aria-label={`Cannot read. Let ${label(p)} read ${n.id === 'total' ? 'the total' : `${n.name}’s shares`}`}
                      onClick={() => onGrant({ viewer: p, subject: n.id === 'total' ? zeroAddress : (n.id as Address) })}
                    >
                      Give access
                    </button>
                  ) : (
                    <span className={lit?.has(n.id + p) ? 'mark-lit' : 'mark-dark'}>
                      <span className="sr">{lit ? (lit.has(n.id + p) ? 'Can read' : 'Cannot read') : 'Checking'}</span>
                    </span>
                  )}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const PROVE = ['Encrypt the question', 'Record the proof'] as const;

function Prove({ me, company, secrets, names, refresh, close }: PageProps & { close: () => void }) {
  const task = useTask(refresh);
  const [viewer, setViewer] = useState('');
  const [name, setName] = useState('');
  const [text, setText] = useState('');
  const [purpose, setPurpose] = useState('');
  const atLeast = parseShares(text);
  const wrong = !!viewer.trim() && !isAddress(viewer.trim());
  const self = isAddress(viewer.trim()) && getAddress(viewer.trim()) === me.address;
  const tooMany = atLeast !== null && atLeast > company.authorised;
  const held = secrets.values.get(company.holders.find((h) => h.address === me.address)!.balance);
  const short = held !== undefined && atLeast !== null && atLeast > held;
  const ready = isAddress(viewer.trim()) && !self && !!atLeast && !tooMany && !!purpose.trim();
  const submit = async () => {
    if (!ready) return;
    const ok = await task.run(PROVE[0], async (step) => {
      const address = getAddress(viewer.trim());
      const sealed = await seal(me, company.address, atLeast);
      step(PROVE[1]);
      await send(me, company.address, companyAbi, 'proveAtLeast', [address, ...sealed, purpose.trim().replace(/\.$/, '')]);
      if (name.trim()) names.rename(address, name);
      return 'Proof recorded. They can open it from the company link';
    });
    if (ok) close();
  };
  return (
    <Pop title="Prove a minimum" onClose={close}>
      <Form onSubmit={submit}>
        <Line label="Who" value={viewer} onChange={(e) => setViewer(e.target.value)} placeholder="0x…" aria-invalid={wrong || self} disabled={!!task.busy} />
        <Line label="Name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Bank" disabled={!!task.busy} />
        <Line label="At least" value={text} onChange={(e) => setText(e.target.value)} inputMode="numeric" placeholder="100,000 shares" aria-invalid={tooMany} disabled={!!task.busy} />
        <Line label="Reason" value={purpose} onChange={(e) => setPurpose(e.target.value)} maxLength={140} placeholder="Loan application" disabled={!!task.busy} />
        {task.busy ? (
          <Progress steps={PROVE} now={task.busy} />
        ) : (
          <p className={`glass-note ${wrong || self || tooMany || short ? 'bad' : ''}`}>
            {wrong
              ? 'That is not a wallet address.'
              : self
                ? 'Pick someone else’s wallet.'
                : tooMany
                  ? `This company can only ever have ${count(company.authorised)} shares.`
                  : short
                    ? 'You hold fewer than that, so they will see a no.'
                    : 'They see your number here and a yes or no, never your real share count. Their wallet and the reason are public.'}
          </p>
        )}
        <button className="primary" disabled={!ready || !!task.busy}>
          {task.busy ? 'Proving…' : 'Prove it'}
        </button>
        {task.failure && <Outcome task={task} />}
      </Form>
    </Pop>
  );
}

function OpenView({ me, company, names, refresh, grant, close }: PageProps & { grant: Grant; close: () => void }) {
  const task = useTask(refresh);
  const [viewer, setViewer] = useState<string>(grant.viewer ?? '');
  const [name, setName] = useState(grant.viewer ? names.nameOf(grant.viewer) : '');
  const [purpose, setPurpose] = useState('');
  const [subjects, setSubjects] = useState<Address[]>(grant.subject ? [grant.subject] : company.isOwner ? [] : [me.address]);
  const choices: Address[] = company.isOwner ? [zeroAddress, ...company.holders.map((h) => h.address)] : [me.address];
  const chosen = subjects.filter((s) => choices.includes(s));
  const ready = isAddress(viewer.trim()) && purpose.trim() && chosen.length > 0 && chosen.length <= 20;
  const submit = async () => {
    const ok = await task.run('Opening the view', async () => {
      const address = getAddress(viewer.trim());
      await send(me, company.address, companyAbi, 'openView', [address, chosen, purpose.trim().replace(/\.$/, '')]);
      if (name.trim()) names.rename(address, name);
      return 'View opened and recorded';
    });
    if (ok) close();
  };
  const wrong = !!viewer.trim() && !isAddress(viewer.trim());
  return (
    <Pop title="Open a view" onClose={close}>
      <Form onSubmit={() => ready && void submit()}>
        <Line label="Who" value={viewer} onChange={(e) => setViewer(e.target.value)} placeholder="0x…" aria-invalid={wrong} />
        <Line label="Name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Lawyer" />
        <Line label="Reason" value={purpose} onChange={(e) => setPurpose(e.target.value)} maxLength={140} placeholder="Checking the register" />
        {company.isOwner && (
          <div className="line" role="group" aria-label="What they can read">
            <span className="line-label">Can read</span>
            <span className="presets wrap">
              {choices.map((c) => (
                <button key={c} type="button" aria-pressed={subjects.includes(c)} onClick={() => setSubjects(subjects.includes(c) ? subjects.filter((s) => s !== c) : [...subjects, c])}>
                  {c === zeroAddress ? 'Total issued' : names.nameOf(c) || (c === me.address ? 'You' : short(c))}
                </button>
              ))}
            </span>
          </div>
        )}
        <p className={`glass-note ${wrong ? 'bad' : ''}`}>
          {wrong ? 'That is not a wallet address.' : 'They see the number as it is today. A view has no time limit and cannot be taken back, but if the number changes, they cannot see the new one. The reason is public. The name stays in this browser.'}
        </p>
        <button className="primary" disabled={!ready || !!task.busy}>
          {task.busy ? 'Opening…' : 'Open view'}
        </button>
        {task.failure && <Outcome task={task} />}
        {task.busy && <span data-busy />}
      </Form>
    </Pop>
  );
}
