import { useState } from 'react';
import { LOCAL, send, type Session } from './chain';
import { eligibilityAbi } from './abi';
import { count } from './company';
import type { PageProps } from './App';
import { Form, Line, Outcome, Pop, Progress, copy, useTask } from './ui';

/** The proof files cover a list of up to 2^10 investors. They are served by this site, so nobody else sees who is proving. */
const DEPTH = 10;
const file = (kind: string) => `${import.meta.env.BASE_URL}zk/semaphore-${DEPTH}.${kind}`;

/** The secret behind an investor's code comes from a signature, so there is nothing to back up and nothing is stored. */
async function identity(me: Session, list: string) {
  const { Identity } = await import('@semaphore-protocol/identity');
  const message = `Open my Stub investor pass.\n\nOnly sign this on Stub. Anyone with this signature could use your pass.\n\nList: ${list}`;
  return new Identity(await me.wallet.signMessage({ account: me.account, message }));
}

const PROVE = ['Open your pass', 'Build the proof', 'Check it on chain'] as const;

/** For a buyer who must show they are a checked investor before bidding. */
export function ProveEligible({ me, company, refresh }: PageProps) {
  const task = useTask(refresh);
  const [code, setCode] = useState('');
  const { eligibility, codes } = company;
  const steps = PROVE as readonly string[];

  const prove = () =>
    task.run(PROVE[0], async (step) => {
      const who = await identity(me, eligibility);
      const mine = who.commitment.toString();
      setCode(mine);
      if (!codes.includes(who.commitment)) throw new Error('Your code is not on the list yet. Send it to the checker, then try again.');
      step(PROVE[1]);
      const [{ generateProof }, { Group }] = await Promise.all([import('@semaphore-protocol/proof'), import('@semaphore-protocol/group')]);
      const p = await generateProof(who, new Group([...codes]), BigInt(me.address), BigInt(company.address), DEPTH, { wasm: file('wasm'), zkey: file('zkey') });
      step(PROVE[2]);
      const proof = {
        merkleTreeDepth: BigInt(p.merkleTreeDepth),
        merkleTreeRoot: BigInt(p.merkleTreeRoot),
        nullifier: BigInt(p.nullifier),
        message: BigInt(p.message),
        scope: BigInt(p.scope),
        points: p.points.map(BigInt),
      };
      await send(me, eligibility, eligibilityAbi, 'prove', [company.address, proof]);
      return 'Proven. You can bid now';
    });
  const show = () =>
    task.run('Opening your pass', async () => {
      setCode((await identity(me, eligibility)).commitment.toString());
    });

  return (
    <section className="panel">
      <h2>Prove you are a checked investor</h2>
      <p>The owner only takes bids from checked investors. You prove you are one of the {count(BigInt(codes.length))} on the list, and nobody learns which one.</p>
      {codes.length < 5 && <p className="fine bad">A list this short hides very little. More investors make it safer.</p>}
      {task.busy && steps.includes(task.busy) ? (
        <Progress steps={PROVE} now={task.busy} />
      ) : (
        <div className="actions">
          <button className="primary" disabled={!!task.busy} onClick={prove}>
            Prove it
          </button>
          {code ? (
            <button className="quiet" onClick={() => copy(code, 'Code copied. Send it to the checker')}>
              Copy my code
            </button>
          ) : (
            <button className="quiet" disabled={!!task.busy} onClick={show}>
              Get my code
            </button>
          )}
        </div>
      )}
      <p className="fine">Not on the list? Send your code to the checker. Do not send it from this wallet, or tell them this address, if you want to stay unknown.</p>
      {!(task.busy && steps.includes(task.busy)) && <Outcome task={task} />}
    </section>
  );
}

/** For the one account that adds investors. */
export function Checker({ me, company, refresh }: PageProps) {
  const [adding, setAdding] = useState(false);
  return (
    <section className="panel">
      <h2>You check investors</h2>
      <p>
        {count(BigInt(company.codes.length))} on the list. Add someone’s code after you have checked them. You will not see which wallet they bid from.
      </p>
      {LOCAL && <p className="fine">Demo list. Four of these are made up, and nobody here has had a real identity check.</p>}
      <button className="primary" onClick={() => setAdding(true)}>
        Add an investor
      </button>
      {adding && <AddInvestor me={me} company={company} refresh={refresh} close={() => setAdding(false)} />}
    </section>
  );
}

function AddInvestor({ me, company, refresh, close }: Pick<PageProps, 'me' | 'company' | 'refresh'> & { close: () => void }) {
  const task = useTask(refresh);
  const [text, setText] = useState('');
  const code = /^\d{20,78}$/.test(text.trim()) ? BigInt(text.trim()) : null;
  const known = code !== null && company.codes.includes(code);
  const wrong = !!text.trim() && code === null;
  const submit = async () => {
    if (code === null || known) return;
    const ok = await task.run('Adding', async () => {
      await send(me, company.eligibility, eligibilityAbi, 'addInvestor', [code]);
      return 'Investor added';
    });
    if (ok) close();
  };
  return (
    <Pop title="Add an investor" onClose={close}>
      <Form onSubmit={submit}>
        <Line label="Code" value={text} onChange={(e) => setText(e.target.value)} inputMode="numeric" placeholder="The long number they sent" aria-invalid={wrong || known} disabled={!!task.busy} />
        <p className={`glass-note ${wrong || known ? 'bad' : ''}`}>
          {wrong ? 'A code is one long number.' : known ? 'That code is on the list already.' : 'The code is public. Who it belongs to stays between you and them.'}
        </p>
        <button className="primary" disabled={code === null || known || !!task.busy}>
          {task.busy ? 'Adding…' : 'Add investor'}
        </button>
        {task.failure && <Outcome task={task} />}
      </Form>
    </Pop>
  );
}
