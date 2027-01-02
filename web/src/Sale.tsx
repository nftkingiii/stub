import { useEffect, useState, type CSSProperties } from 'react';
import { getAddress, isAddress, zeroAddress, zeroHash, type Address } from 'viem';
import { companyAbi } from './abi';
import { DOLLAR, LOCAL, getDollars, mintsFor, reader, seal, send, tokenAbi } from './chain';
import { STAGE, count, day, loadCompany, money, parsePrice, short } from './company';
import type { PageProps } from './App';
import { Checker, ProveEligible } from './Eligible';
import { Paper, Roll } from './Sheet';
import { copyLink, Form, Line, Outcome, Pop, Progress, Sealed, Who, useTask } from './ui';

export function Sale(props: PageProps) {
  const { me, company, secrets, names } = props;
  const { offer } = company;
  const task = useTask();
  const waitingForAnswer = offer.stage === STAGE.offered;
  const funded = usePublic(props, offer.funded, waitingForAnswer);
  const agreed = usePublic(props, offer.result, waitingForAnswer);
  const { bids } = company;
  const myBid = bids.find((b) => b.buyer === company.viewer);
  // A bidder sees their own bid. Everyone else sees the best one, which stays nameless until it wins.
  const shown = myBid ?? offer;
  const winner = agreed.value ? bids[agreed.value - 1]?.buyer : undefined;
  const nameOf = (a: Address) => names.nameOf(a) || short(a);
  const mine = company.holders.find((h) => h.address === me.address);
  const set = company.holders.filter((h) => h.minimum !== zeroHash).length;
  const one = offer.stage === STAGE.accepted ? offer.buyer : winner ?? (bids.length === 1 ? bids[0]!.buyer : undefined);
  const who = one ? nameOf(one) : offer.stage === STAGE.offered ? 'Best bid' : `${bids.length} buyers`;
  const sold = offer.stage === STAGE.none && company.saleId > 0n && company.holders.length === 1 && company.holders[0]!.address === company.owner;
  const steps = ['Invite', 'Offer', 'Answer', 'Payout'];
  const at = sold ? 4 : offer.stage;

  const price = secrets.values.get(shown.price);
  const total = secrets.values.get(shown.escrow);
  const canOpen = [shown.price, shown.escrow].some((h) => company.readable.has(h) && !secrets.values.has(h));
  const opened = [shown.price, shown.escrow].filter((h) => secrets.values.has(h));
  const [heading, lede] = sold
    ? ['The company was sold', `Every holder was paid and ${company.isOwner ? 'you now own' : `${names.nameOf(company.owner) || short(company.owner)} now owns`} the company.`]
    : offer.stage === STAGE.none
      ? ['Sell the whole company', 'This sells every share and hands the company over. Each holder seals the lowest price they would take. One buyer or several seal an offer. The chain answers yes or no, and every losing price stays sealed.']
      : offer.stage === STAGE.invited
        ? bids.length > 1
          ? [`${offer.placed} of ${bids.length} bids are in`, `Nobody can see anyone else’s bid. Open until ${day(offer.deadline)}.`]
          : ['Waiting for an offer', company.isBuyer ? 'You are invited to offer for every share.' : `${who} is invited to offer for every share.`]
        : offer.stage === STAGE.offered
          ? [offer.placed > 1 ? 'The bids are in' : 'Offer on the table', `Open until ${day(offer.deadline)}.`]
          : ['Paying holders', 'Each payment is that holder’s shares times the price. Amounts stay sealed.'];

  return (
    <>
      <div className="title">
        <div>
          <h1>{heading}</h1>
          <p className="lede">{lede}</p>
        </div>
        {!sold && <Dollars {...props} />}
      </div>
      <ol className="steps" aria-label="Sale progress">
        {steps.map((s, i) => (
          <li key={s} className={i < at ? 'done' : ''} aria-current={i === at ? 'step' : undefined}>
            {s}
          </li>
        ))}
      </ol>
      {sold && <Dollars {...props} large />}
      <div className={sold ? 'split sold' : 'split'}>
        {!sold && (
          <section>
            <Paper className="offer" label="The offer" stamps={[{ seed: myBid?.buyer ?? one ?? offer.buyer, lit: price !== undefined }, { seed: company.address, lit: total !== undefined }]}>
              <div className={`cell ${price !== undefined ? 'lit' : ''}`}>
                <div className="cell-top">
                  <div>
                    <b>{offer.stage === STAGE.none ? 'No buyer yet' : company.isBuyer ? 'You' : who}</b>
                    <span>Price per share</span>
                  </div>
                </div>
                <div className="cell-end">
                  {price !== undefined ? <Big value={price} /> : <span className="shut">{shown.price !== zeroHash ? 'Sealed' : offer.placed ? 'Sealed bids' : 'Waiting for an offer'}</span>}
                </div>
              </div>
              <div className={`cell wide-cell ${total !== undefined ? 'lit' : ''}`}>
                <div className="cell-top">
                  <div>
                    <b>Held by the contract</b>
                    <span>Total for every share</span>
                  </div>
                </div>
                <div className="cell-end">
                  {total !== undefined ? <Big value={total} /> : <span className="shut">{shown.escrow !== zeroHash || offer.placed ? 'Sealed' : 'Nothing held yet'}</span>}
                </div>
              </div>
            </Paper>
            {(offer.stage >= STAGE.offered || canOpen || opened.length > 0) && <div className="proof">
              {offer.stage >= STAGE.offered && <p className={funded.answer === false ? 'bad' : ''}>
                {offer.stage === STAGE.accepted || funded.answer ? (
                  <>
                    <b>{offer.placed > 1 ? 'The best bid is fully funded.' : 'Fully funded.'}</b> Proven on chain. The amount stays sealed.
                  </>
                ) : funded.answer === false ? (
                  <b>Not fully funded</b>
                ) : (
                  funded.problem || 'Checking the money…'
                )}
              </p>}
              {(offer.stage === STAGE.accepted || agreed.answer !== undefined) && (
                <p className={agreed.answer === false ? 'bad' : ''}>
                  {agreed.answer === false ? (
                    <>
                      <b>The answer is no.</b> {funded.answer === false ? 'An offer without the money is always a no.' : 'Holders of half the shares or more did not agree. Their prices stay sealed.'}
                    </>
                  ) : (
                    <>
                      <b>The answer is yes.</b> {winner && bids.length > 1 ? `${nameOf(winner)} made the best bid, and holders` : 'Holders'} of more than half the shares would take it. Their own prices stay sealed.
                    </>
                  )}
                </p>
              )}
              {canOpen && (
                <button
                  className="quiet"
                  disabled={!!task.busy}
                  onClick={() =>
                    task.run('Opening the price', async () => {
                      await secrets.read(company.address, [shown.price, shown.escrow].filter((h) => company.readable.has(h)));
                    })
                  }
                >
                  Open the price
                </button>
              )}
              {!canOpen && opened.length > 0 && (
                <button className="quiet" onClick={() => secrets.hide(opened)}>
                  Hide the price
                </button>
              )}
            </div>}
            <Outcome task={task} />
            {bids.length > 0 && (bids.length > 1 || company.eligibleOnly) && (
              <ul className="rows panel" aria-label="Buyers">
                {bids.map((b) => (
                  <li key={b.buyer}>
                    <Who address={b.buyer} name={names.nameOf(b.buyer)} me={b.buyer === me.address} note={company.eligibleOnly ? (b.eligible ? 'Checked investor' : 'Not proven yet') : undefined} />
                    <span className="num">{b.buyer === winner ? <span className="good">Best bid</span> : b.placed ? <span className="good">Bid sealed</span> : 'No bid yet'}</span>
                  </li>
                ))}
              </ul>
            )}
            {(offer.stage === STAGE.invited || offer.stage === STAGE.offered) && (
              <ul className="rows panel" aria-label="Lowest prices">
                {company.holders.map((h) => (
                  <li key={h.address}>
                    <Who address={h.address} name={names.nameOf(h.address)} me={h.address === me.address} />
                    <span className="num">{h.minimum === zeroHash ? 'No lowest price' : <span className="good">Price sealed</span>}</span>
                  </li>
                ))}
              </ul>
            )}
            {offer.stage === STAGE.accepted && (
              <ul className="rows panel">
                {company.holders
                  .filter((h) => h.address !== offer.buyer)
                  .map((h) => (
                    <li key={h.address}>
                      <Who address={h.address} name={names.nameOf(h.address)} me={h.address === me.address} />
                      <span className="num">{h.paid ? <span className="good">Paid</span> : 'Waiting'}</span>
                    </li>
                  ))}
              </ul>
            )}
          </section>
        )}
        {company.isChecker && !company.isOwner && !company.isBuyer && !mine && !sold ? (
          <Checker {...props} />
        ) : company.isBuyer && offer.stage <= STAGE.offered ? (
          <Buyer {...props} funded={funded} agreed={agreed} set={set} />
        ) : company.isOwner || offer.stage === STAGE.accepted ? (
          <div className="stack">
            {mine && <Lowest {...props} handle={mine.minimum} />}
            <Owner {...props} funded={funded} agreed={agreed} />
          </div>
        ) : mine && (offer.stage === STAGE.invited || offer.stage === STAGE.offered) ? (
          <div className="stack">
            <Lowest {...props} handle={mine.minimum} />
            {offer.stage === STAGE.offered && <Ask {...props} funded={funded} agreed={agreed} />}
          </div>
        ) : !sold ? (
          <section className="panel">
            <h2>Nothing for you to do</h2>
            <p>{offer.stage === STAGE.none ? 'Only the owner can start a sale.' : 'The buyer and the owner are working it out. You will be paid here if it goes through.'}</p>
          </section>
        ) : null}
      </div>
    </>
  );
}

export const Big = ({ value }: { value: bigint }) => (
  <strong style={{ '--len': money(value).length } as CSSProperties}>
    <Roll value={value} format={money} />
  </strong>
);

/** Yes or no facts the contract made public, with Zama's signed proof. */
type Fact = { answer?: boolean; value?: number; proof?: `0x${string}`; problem?: string };
type Facts = { funded: Fact; agreed: Fact };
function usePublic({ me }: PageProps, handle: `0x${string}`, wanted: boolean): Fact {
  const active = wanted && handle !== zeroHash;
  const [state, setState] = useState<Fact & { handle?: string }>({});
  useEffect(() => {
    if (!active) return;
    let stop = false;
    let timer = 0;
    const ask = async () => {
      try {
        const { clearValues, decryptionProof } = await me.zama.decryption.decryptPublicValues([handle]);
        const value = Number(clearValues[handle]);
        if (!stop) setState({ handle, value, answer: value !== 0, proof: decryptionProof });
      } catch (error) {
        console.warn(error);
        if (stop) return;
        setState({ handle, problem: 'Still being computed' });
        timer = window.setTimeout(ask, 6000);
      }
    };
    void ask();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [active, handle, me]);
  return active && state.handle === handle ? state : {};
}

export function Dollars({ me, company, secrets, names, large }: PageProps & { large?: boolean }) {
  const task = useTask();
  if (company.dollars === zeroHash) return null;
  const value = secrets.values.get(company.dollars);
  return (
    <div className="purse">
      {large ? (
        <Paper className="offer" label="Your test dollars" stamps={[{ seed: me.address, lit: value !== undefined }]}>
          <div className={`cell ${value !== undefined ? 'lit' : ''}`}>
            <div className="cell-top">
              <div>
                <b>{names.nameOf(me.address) || 'You'}</b>
                <span>All your test dollars</span>
              </div>
            </div>
            <div className="cell-end">{value !== undefined ? <Big value={value} /> : <span className="shut">Sealed, you can open it</span>}</div>
          </div>
        </Paper>
      ) : (
        <>
          <span>Your test dollars</span>
          {value !== undefined && <Sealed value={value} readable format={money} />}
        </>
      )}
      {value !== undefined ? (
        <button className="quiet" onClick={() => secrets.hide([company.dollars])}>
          Hide
        </button>
      ) : (
        <button
          className="quiet"
          disabled={!!task.busy}
          onClick={() =>
            task.run('Opening your balance', async () => {
              await secrets.read(DOLLAR!, [company.dollars]);
            })
          }
        >
          Open
        </button>
      )}
      <Outcome task={task} />
    </div>
  );
}

/** One press compares the sealed offer with every sealed minimum. Anyone may do it. */
function Ask({ me, company, refresh, funded, agreed }: PageProps & Facts) {
  const task = useTask(refresh);
  const total = company.holders.length;
  const counted = company.offer.counted >= total;
  const ask = () =>
    task.run('Comparing sealed prices', async (step) => {
      for (;;) {
        const { offer, holders } = await loadCompany(company.address, me.address);
        if (offer.stage !== STAGE.offered || offer.counted >= holders.length) return 'Counted. The answer is on its way';
        if (offer.counted) step(`${offer.counted} of ${holders.length} holders compared`);
        await send(me, company.address, companyAbi, 'countHolders', []);
      }
    });
  if (counted)
    return (
      <section className="panel">
        <h2>{agreed.answer === undefined ? 'Waiting for the answer' : agreed.answer ? 'The holders agreed' : 'The holders did not agree'}</h2>
        <p>{agreed.answer === undefined ? 'Zama is opening one sealed yes or no. This can take a minute.' : agreed.answer ? 'The owner can now accept the offer.' : 'The buyer gets their money back when the owner closes the offer, or after its deadline.'}</p>
      </section>
    );
  return (
    <section className="panel">
      <h2>Ask the holders</h2>
      <p>The contract compares the sealed offer with each sealed lowest price. Everyone sees one answer, yes or no. The prices stay sealed.</p>
      <button className="primary" disabled={!funded.answer || !!task.busy} onClick={ask}>
        Ask the holders
      </button>
      {funded.answer === false && <p className="fine">The money is not there, so this offer cannot go ahead.</p>}
      <Outcome task={task} />
    </section>
  );
}

function Lowest(props: PageProps & { handle: `0x${string}` }) {
  const { company, secrets, handle } = props;
  const task = useTask();
  const [setting, setSetting] = useState(false);
  const { stage } = company.offer;
  if (stage !== STAGE.invited && stage !== STAGE.offered) return null;
  const has = handle !== zeroHash;
  const value = secrets.values.get(handle);
  const open = stage === STAGE.invited;
  return (
    <section className="panel">
      <h2>Your lowest price</h2>
      <p>
        {has
          ? 'Sealed. Only you can open it. The owner and the buyer cannot.'
          : open
            ? 'What is the least you would take for one share? It is sealed before it leaves this browser. Without one, you count as a no.'
            : 'You did not set one before bidding closed, so you count as a no.'}
      </p>
      {value !== undefined && <Sealed value={value} readable format={money} />}
      <div className="actions">
        {open && (
          <button className={has ? 'quiet' : 'primary'} onClick={() => setSetting(true)}>
            {has ? 'Change it' : 'Set my lowest price'}
          </button>
        )}
        {has &&
          (value === undefined ? (
            <button className="quiet" disabled={!!task.busy} onClick={() => task.run('Opening it', async () => void (await secrets.read(company.address, [handle])))}>
              Open
            </button>
          ) : (
            <button className="quiet" onClick={() => secrets.hide([handle])}>
              Hide
            </button>
          ))}
      </div>
      <Outcome task={task} />
      {setting && <SetLowest {...props} close={() => setSetting(false)} />}
    </section>
  );
}

const LOWEST = ['Encrypt your price', 'Seal it on chain'] as const;

function SetLowest({ me, company, refresh, close }: PageProps & { close: () => void }) {
  const task = useTask(refresh);
  const [text, setText] = useState('');
  const price = parsePrice(text);
  const tooHigh = price !== null && price > company.maxPrice;
  const ready = !!price && !tooHigh;
  const submit = async () => {
    if (!ready) return;
    const ok = await task.run(LOWEST[0], async (step) => {
      const sealed = await seal(me, company.address, price);
      step(LOWEST[1]);
      await send(me, company.address, companyAbi, 'sealMinimum', sealed);
      return 'Your lowest price is sealed';
    });
    if (ok) close();
  };
  return (
    <Pop title="Your lowest price" onClose={close}>
      <Form onSubmit={submit}>
        <Line label="Price" value={text} onChange={(e) => setText(e.target.value)} inputMode="decimal" placeholder="0.20 a share" aria-invalid={tooHigh} disabled={!!task.busy} />
        {task.busy ? (
          <Progress steps={LOWEST} now={task.busy} />
        ) : (
          <p className={`glass-note ${tooHigh ? 'bad' : ''}`}>
            {tooHigh
              ? `The most this company can take is ${money(company.maxPrice)} a share.`
              : 'Others can see that you set one, never the price. You can change it until bidding closes. If the sale goes through, you are paid the offer price, even when it is above yours.'}
          </p>
        )}
        <button className="primary" disabled={!ready || !!task.busy}>
          {task.busy ? 'Sealing…' : 'Seal my price'}
        </button>
        {task.failure && <Outcome task={task} />}
      </Form>
    </Pop>
  );
}

function Owner(props: PageProps & Facts) {
  const { me, company, names, refresh, agreed } = props;
  const { bids } = company;
  const task = useTask(refresh);
  const [inviting, setInviting] = useState(false);
  const { offer } = company;
  const only = bids.length === 1 ? names.nameOf(bids[0]!.buyer) || short(bids[0]!.buyer) : undefined;
  const act = (label: string, fn: string, args: unknown[], done: string) =>
    task.run(label, async () => {
      await send(me, company.address, companyAbi, fn, args);
      return done;
    });

  if (offer.stage === STAGE.none)
    return (
      <section className="panel">
        <h2>How it works</h2>
        {company.holders.length > 0 && !company.holders.some((h) => h.address === me.address) && (
          <p className="bad">You hold no shares yourself, so you would lose the company and be paid nothing. Issue yourself shares first if that is not what you want.</p>
        )}
        {company.holders.length ? (
          <ol className="how">
            <li>You invite the buyer’s wallet, or up to five buyers to bid against each other.</li>
            <li>Each holder seals the lowest price they would take.</li>
            <li>Each buyer opens the company link and seals an offer. The contract holds their money.</li>
            <li>The contract compares the sealed prices and answers yes or no.</li>
            <li>On a yes, you can accept. Every holder is paid, the buyer gets the company with the right to issue the rest of the shares, and other buyers get their money back.</li>
          </ol>
        ) : (
          <p>Issue shares first, then come back to sell.</p>
        )}
        <button className="primary" disabled={!company.holders.length} onClick={() => setInviting(true)}>
          Invite a buyer
        </button>
        {inviting && <Invite {...props} close={() => setInviting(false)} />}
      </section>
    );
  if (offer.stage === STAGE.invited)
    return (
      <section className="panel">
        <h2>Send {only ?? 'the buyers'} the link</h2>
        <ol className="how">
          <li>Send the same link to your holders first. Each sets a lowest price on this page before the offer arrives.</li>
          <li>{only ? `The buyer connects the wallet you invited, ${short(bids[0]!.buyer)},` : 'Each buyer connects the wallet you invited,'} opens the total shares and presses Make an offer.</li>
          <li>{only ? 'Then the contract asks the holders, and you decide.' : 'When every bid is in, or you close bidding, the contract finds the best one without opening any.'}</li>
        </ol>
        <div className="actions">
        <button className="primary" onClick={() => copyLink(`Link copied. Send it to ${only ?? 'every buyer'}`)}>
          Copy company link
        </button>
        {bids.length < 5 && (
          <button className="quiet" onClick={() => setInviting(true)}>
            Add another buyer
          </button>
        )}
        {offer.placed > 0 && (
          <button className="quiet" disabled={!!task.busy} onClick={() => act('Closing bidding', 'closeBidding', [], 'Bidding closed')}>
            Close bidding
          </button>
        )}
        <button className="quiet" disabled={!!task.busy} onClick={() => act('Calling it off', 'closeOffer', [], offer.placed ? 'Sale called off. Every bid was returned' : 'Sale called off')}>
          Call it off
        </button>
        </div>
        <Outcome task={task} />
        {inviting && <Invite {...props} close={() => setInviting(false)} />}
      </section>
    );
  if (offer.stage === STAGE.offered) {
    const expired = offer.deadline * 1000 < Date.now();
    return (
      <>
        {!agreed.answer && <Ask {...props} />}
        <section className="panel">
          <h2>{agreed.answer ? 'The holders agreed' : 'Your decision'}</h2>
          <p>
            {agreed.answer
              ? 'Accepting binds every holder. Each is paid their shares times the price, and the company passes to the buyer.'
              : agreed.answer === false
                ? 'Close the offer to return the money. You can invite a buyer again, and holders then set new prices.'
                : 'You can accept once the answer is yes, or decline now.'}
          </p>
          <div className="actions">
            {agreed.answer !== false && (
              <button
                className="primary"
                disabled={!agreed.answer || expired || !!task.busy}
                onClick={() => act('Accepting', 'acceptOffer', [agreed.value, agreed.proof], 'Offer accepted. Pay the holders next')}
              >
                Accept offer
              </button>
            )}
            <button className="quiet" disabled={!!task.busy} onClick={() => act('Returning the money', 'closeOffer', [], 'Sale closed. Every buyer has their money back')}>
              {agreed.answer === false ? 'Return the money' : 'Decline'}
            </button>
          </div>
          {expired && <p className="fine">This offer has passed its deadline.</p>}
          <Outcome task={task} />
        </section>
      </>
    );
  }
  const waiting = company.holders.filter((h) => !h.paid && h.address !== offer.buyer);
  const payAll = () =>
    task.run('Paying', async (step) => {
      for (const [i, h] of waiting.entries()) {
        step(`Paying ${names.nameOf(h.address) || short(h.address)}, ${i + 1} of ${waiting.length}`);
        const now = await loadCompany(company.address, me.address);
        if (now.holders.find((x) => x.address === h.address)?.paid) continue;
        await send(me, company.address, companyAbi, 'payHolder', [h.address]);
      }
      return 'Everyone is paid';
    });
  return (
    <section className="panel">
      <h2>Pay the holders</h2>
      <p>Anyone can press this. The money can only go to the holders.</p>
      <button className="primary" disabled={!waiting.length || !!task.busy} onClick={payAll}>
        Pay {waiting.length} {waiting.length === 1 ? 'holder' : 'holders'}
      </button>
      <Outcome task={task} />
    </section>
  );
}

const INVITE = ['Set who can bid', 'Invite the buyer', 'Let them read the total'] as const;

function Invite({ me, company, names, refresh, close }: PageProps & { close: () => void }) {
  const task = useTask(refresh);
  const [buyer, setBuyer] = useState('');
  const [name, setName] = useState('');
  const wrong = !!buyer.trim() && !isAddress(buyer.trim());
  const [days, setDays] = useState('7');
  const [checked, setChecked] = useState(company.eligibleOnly);
  const first = company.offer.stage === STAGE.none;
  const dayCount = Number(days);
  const badDays = !Number.isInteger(dayCount) || dayCount < 1 || dayCount > 29;
  const inside = isAddress(buyer.trim()) && [company.owner, ...company.holders.map((h) => h.address)].includes(getAddress(buyer.trim()));
  const twice = isAddress(buyer.trim()) && company.bids.some((b) => b.buyer === getAddress(buyer.trim()));
  const ready = isAddress(buyer.trim()) && !inside && !twice && !badDays;
  const steps = checked === company.eligibleOnly ? INVITE.slice(1) : INVITE;
  const submit = async () => {
    if (!ready) return;
    const ok = await task.run(steps[0]!, async (step) => {
      const address = getAddress(buyer.trim());
      if (checked !== company.eligibleOnly) await send(me, company.address, companyAbi, 'setEligibleOnly', [checked]);
      step(INVITE[1]);
      await send(me, company.address, companyAbi, 'inviteBuyer', [address, Math.floor(Date.now() / 1000) + dayCount * 86400]);
      if (name.trim()) names.rename(address, name);
      step(INVITE[2]);
      await send(me, company.address, companyAbi, 'openView', [address, [zeroAddress], 'Buyer pricing an offer']);
      return 'Buyer invited. Send them the company link';
    });
    if (ok) close();
  };
  return (
    <Pop title="Invite a buyer" onClose={close}>
      <Form onSubmit={submit}>
        <Line label="Wallet" value={buyer} onChange={(e) => setBuyer(e.target.value)} placeholder="0x…" aria-invalid={wrong || inside} disabled={!!task.busy} />
        <Line label="Name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Orchard" disabled={!!task.busy} />
        {first && (
          <Line label="Open for" value={days} onChange={(e) => setDays(e.target.value.replace(/\D/g, '').slice(0, 2))} inputMode="numeric" aria-label="Days the sale stays open" aria-invalid={badDays} disabled={!!task.busy}>
            {['3', '7', '14'].map((d) => (
              <button key={d} type="button" aria-pressed={days === d} onClick={() => setDays(d)}>
                {d} days
              </button>
            ))}
          </Line>
        )}
        {first && (
          <div className="line" role="group" aria-label="Who can bid">
            <span className="line-label">Can bid</span>
            <span className="presets wrap">
              <button type="button" aria-pressed={!checked} onClick={() => setChecked(false)}>
                Anyone I invite
              </button>
              <button type="button" aria-pressed={checked} onClick={() => setChecked(true)}>
                Checked investors only
              </button>
            </span>
          </div>
        )}
        {task.busy ? (
          <Progress steps={steps} now={task.busy} />
        ) : (
          <p className={`glass-note ${wrong || inside || twice || badDays ? 'bad' : ''}`}>
            {wrong ? 'That is not a wallet address.' : inside ? 'The buyer cannot be the owner or an existing holder.' : twice ? 'You have invited that wallet already.' : badDays ? 'Pick between 1 and 29 days.' : checked ? 'They must prove they are on the checked list. You will see that they are, but not which investor they are.' : 'They can read total issued shares, but no single holding. The name stays in this browser.'}
          </p>
        )}
        <button className="primary" disabled={!ready || !!task.busy}>
          {task.busy ? 'Inviting…' : 'Invite buyer'}
        </button>
        {task.failure && <Outcome task={task} />}
      </Form>
    </Pop>
  );
}

function Buyer(props: PageProps & Facts & { set: number }) {
  const { me, company, secrets, refresh, set } = props;
  const task = useTask(refresh);
  const [offering, setOffering] = useState(false);
  const total = secrets.values.get(company.total);

  const bid = company.bids.find((b) => b.buyer === company.viewer)!;
  const waiting = company.bids.length - company.offer.placed;
  if (bid.placed) {
    const over = company.offer.deadline * 1000 < Date.now();
    return (
      <div className="stack">
      {company.offer.stage === STAGE.offered && <Ask {...props} />}
      <section className="panel">
        <h2>Your offer is in</h2>
        {waiting > 0 && company.offer.stage === STAGE.invited && <p>Waiting for {waiting} other {waiting === 1 ? 'buyer' : 'buyers'}, or for the owner to close bidding.</p>}
        <p>{over ? 'The deadline has passed, so you can take the money back.' : 'The money is held by the contract until the owner decides or the deadline passes.'}</p>
        <button
          className="quiet"
          disabled={!over || !!task.busy}
          onClick={() =>
            task.run('Returning your money', async () => {
              await send(me, company.address, companyAbi, 'closeOffer', []);
              return 'Your money is back';
            })
          }
        >
          Take the offer back
        </button>
        <Outcome task={task} />
      </section>
      </div>
    );
  }
  if (company.eligibleOnly && !bid.eligible) return <ProveEligible {...props} />;
  if (total === undefined)
    return (
      <section className="panel">
        <h2>First, see how many shares there are</h2>
        <p>Your offer is one price for each share. Open the total, then you can make your offer.</p>
        {company.readable.has(company.total) ? (
          <button
            className="primary"
            disabled={!!task.busy}
            onClick={() =>
              task.run('Opening the total', async () => {
                await secrets.read(company.address, [company.total]);
              })
            }
          >
            Open total shares
          </button>
        ) : (
          <p>Ask the owner to open a view of total issued shares to this wallet: {short(me.address)}.</p>
        )}
        <Outcome task={task} />
      </section>
    );

  return (
    <section className="panel">
      <h2>Your turn</h2>
      <p>
        Name one price for all {count(total)} shares.{' '}
        {company.bids.length > 1 ? 'You get one bid. The owner sees only the best bid, once bidding closes, and other buyers never see yours unless it wins.' : 'Only you and the owner can open it.'}
      </p>
      <p className={set ? 'fine' : 'fine bad'}>
        {set} of {company.holders.length} {company.holders.length === 1 ? 'holder has' : 'holders have'} set a lowest price. Anyone without one counts as a no.
      </p>
      <button className="primary" onClick={() => setOffering(true)}>
        Make an offer
      </button>
      {offering && <Offer {...props} total={total} close={() => setOffering(false)} />}
    </section>
  );
}

export const OFFER = ['Get test dollars', 'Allow the payment', 'Encrypt the price', 'Place the offer'] as const;

/** Tops up the wallet's test dollars, then lets one contract take a payment within the hour. */
export async function fund({ me, company, secrets }: Pick<PageProps, 'me' | 'secrets'> & { company: Pick<PageProps['company'], 'dollars'> }, cost: bigint, spender: Address, step: (text: string) => void, setPhase: (phase: string) => void) {
  setPhase(OFFER[0]);
  const held = company.dollars === zeroHash ? 0n : (await secrets.read(DOLLAR!, [company.dollars])).get(company.dollars) ?? 0n;
  if (held < cost) await getDollars(me, cost - held, step);
  setPhase(OFFER[1]);
  if (await reader.readContract({ address: DOLLAR!, abi: tokenAbi, functionName: 'isOperator', args: [me.address, spender] })) return;
  step('Approve the payment in your wallet');
  await send(me, DOLLAR!, tokenAbi, 'setOperator', [spender, Math.floor(Date.now() / 1000) + 3600]);
}

function Offer({ me, company, secrets, refresh, total, close }: PageProps & { total: bigint; close: () => void }) {
  const task = useTask(refresh);
  const [text, setText] = useState('');
  const [phase, setPhase] = useState<string>(OFFER[0]);
  const price = parsePrice(text);
  const cost = price !== null ? price * total : undefined;
  const tooHigh = price !== null && price > company.maxPrice;
  const ready = !!cost && !tooHigh;
  const mints = cost ? mintsFor(cost) : 1;

  const submit = async () => {
    if (!ready) return;
    const ok = await task.run('Checking your balance', async (step) => {
      await fund({ me, company, secrets }, cost!, company.address, step, setPhase);
      setPhase(OFFER[2]);
      step('This can take half a minute');
      const sealed = await seal(me, company.address, price!);
      setPhase(OFFER[3]);
      step('Approve the offer in your wallet');
      await send(me, company.address, companyAbi, 'makeOffer', sealed);
      return 'Offer placed';
    });
    if (ok) close();
  };
  const sum = cost ? money(cost) : '$0.00';
  return (
    <Pop title="Make an offer" onClose={close}>
      <div className="pop-split">
        <Paper className="preview" label="Your offer" stamps={[{ seed: me.address, lit: ready }]}>
          <div className="cell">
            <div className="cell-top">
              <div>
                <b>Your offer</b>
                <span>For {count(total)} shares</span>
              </div>
            </div>
            <div className="cell-end">
              <strong style={{ '--len': Math.max(sum.length, 8) } as CSSProperties}>{sum}</strong>
              <span>in total</span>
            </div>
          </div>
        </Paper>
        <Form onSubmit={submit}>
          <Line label="Price" value={text} onChange={(e) => setText(e.target.value)} inputMode="decimal" placeholder="0.10 a share" aria-invalid={tooHigh} disabled={!!task.busy} />
          {task.busy ? (
            <>
              <Progress steps={OFFER} now={phase} />
              <p className="glass-note" role="status">
                {task.busy}
              </p>
            </>
          ) : (
            <p className={`glass-note ${tooHigh ? 'bad' : ''}`}>
              {tooHigh
                ? `The most this company can take is ${money(company.maxPrice)} a share.`
                : `Paid in test dollars${LOCAL ? '' : ' on BNB testnet'}. Stub mints any you are missing.${mints > 1 ? ` That is $1,000,000 at a time, so this offer can take ${mints} mints. A lower price is quicker.` : ''}`}
            </p>
          )}
          <button className="primary" disabled={!ready || !!task.busy}>
            {task.busy ? 'Placing…' : 'Place offer'}
          </button>
          {task.failure && <Outcome task={task} />}
        </Form>
      </div>
    </Pop>
  );
}
