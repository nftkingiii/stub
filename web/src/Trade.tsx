import { useState, type CSSProperties } from 'react';
import { getAddress, isAddress, zeroHash, type Address } from 'viem';
import { companyAbi, marketAbi, tradeAbi } from './abi';
import type { PageProps } from './App';
import { LOCAL, MARKET, TRADE, mintsFor, seal, send } from './chain';
import { STAGE, TRADE_STATE, count, day, money, parsePrice, parseShares, short, type Company } from './company';
import { Big, Dollars, OFFER, fund } from './Sale';
import { Paper, Roll } from './Sheet';
import { Form, Line, Outcome, Percent, Pop, Progress, ShareLine, Who, copyLink, useTask } from './ui';

type Deal = Company['trades'][number];
// The swap runs through the company, so its refusals can come back through this contract.
const swapAbi = [...tradeAbi, ...companyAbi.filter((x) => x.type === 'error' && !tradeAbi.some((t) => t.type === 'error' && t.name === x.name))];
const DAY = 86_400;
const late = (d: Deal) => d.deadline * 1000 < Date.now();

/** One holder sells some shares to one buyer. The company itself does not change hands. */
export function Trade(props: PageProps) {
  const { me, company, names } = props;
  const [selling, setSelling] = useState(false);
  const holds = company.holders.some((h) => h.address === me.address);
  const frozen = company.offer.stage >= STAGE.offered || company.offer.placed > 0;
  const nameOf = (a: Address) => (a === me.address ? 'You' : names.nameOf(a) || short(a));
  const all = [...company.trades].reverse();
  const party = (d: Deal) => d.seller === me.address || d.buyer === me.address;
  const mine = all.filter((d) => party(d) && d.state !== TRADE_STATE.cancelled).slice(0, 6);
  const rest = all.filter((d) => !mine.includes(d));
  // One buyer can be waiting on several offers. Letting them in once covers them all.
  const knocking = company.isOwner ? [...new Set(all.filter((d) => d.state === TRADE_STATE.open && !late(d) && !d.buyerAdmitted).map((d) => d.buyer))] : [];
  return (
    <>
      <div className="title">
        <div>
          <h1>Sell some shares</h1>
          <p className="lede">{MARKET ? 'List shares on the marketplace, or offer them to one buyer. Prices stay sealed' : 'One holder sells to one buyer. Neither shows the other their price'}, and the company stays with its owner.</p>
        </div>
        <div className="actions">
          <Dollars {...props} />
          {holds && (
            <button className="primary" disabled={frozen} onClick={() => setSelling(true)}>
              Sell my shares
            </button>
          )}
        </div>
      </div>
      {frozen && <p className="banner">Shares are frozen while the whole company is under offer.</p>}
      {knocking.map((buyer) => (
        <LetIn key={buyer} {...props} buyer={buyer} />
      ))}
      {mine.length > 0 && (
        <div className="deals">
          {mine.map((d) => (
            <DealCard key={d.number} {...props} deal={d} nameOf={nameOf} frozen={frozen} />
          ))}
        </div>
      )}
      {!mine.length && (
        <section className="panel">
          <h2>{holds ? (MARKET ? 'How selling to one buyer works' : 'How it works') : 'Nothing for you here yet'}</h2>
          {holds ? (
            <ol className="how">
              <li>Choose a buyer and seal two numbers: how many shares, and the least you would take for each.</li>
              <li>The buyer can open the share count, but never your least price. They seal one price and get one try.</li>
              <li>If their price is high enough, shares and money swap in the same moment. If not, nothing moves.</li>
              <li>Only the two of you can open the result.</li>
            </ol>
          ) : (
            <p>Holders can sell shares here. When someone offers you theirs, the offer appears on this page.</p>
          )}
        </section>
      )}
      {rest.length > 0 && (
        <section className="panel">
          <h2>{mine.length ? 'Other private sales' : 'Private sales'}</h2>
          <ul className="rows">
            {rest.map((d) => (
              <li key={d.number}>
                <Who address={d.seller} name={names.nameOf(d.seller)} me={d.seller === me.address} note={`Offered to ${nameOf(d.buyer)}`} />
                <span className="num">{d.state === TRADE_STATE.cancelled ? 'Taken back' : d.state === TRADE_STATE.answered ? 'Answered, result sealed' : late(d) ? 'Ran out' : `Open until ${day(d.deadline)}`}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {selling && <Sell {...props} close={() => setSelling(false)} />}
    </>
  );
}

/** A company decides who may hold its shares, so a new buyer waits for the owner. */
function LetIn({ me, company, names, refresh, buyer }: PageProps & { buyer: Address }) {
  const task = useTask(refresh);
  const who = names.nameOf(buyer) || short(buyer);
  return (
    <div className="banner with-action">
      <p>
        <b>A holder wants to sell shares to {who}.</b> They cannot hold shares here until you allow it. You will not see the price.
      </p>
      <button
        className="primary"
        disabled={!!task.busy}
        onClick={() =>
          task.run('Allowing them', async () => {
            await send(me, company.address, companyAbi, 'admit', [buyer, true]);
            return `${who} can now hold shares`;
          })
        }
      >
        {task.busy ? 'Allowing…' : `Allow ${who}`}
      </button>
      {task.failure && <Outcome task={task} />}
    </div>
  );
}

function DealCard(props: PageProps & { deal: Deal; nameOf: (a: Address) => string; frozen: boolean }) {
  const { me, company, secrets, refresh, deal: d, nameOf, frozen } = props;
  const task = useTask(refresh);
  const [pricing, setPricing] = useState(false);
  const seller = d.seller === me.address;
  const other = nameOf(seller ? d.buyer : d.seller);
  const answered = d.state === TRADE_STATE.answered;
  const see = (h: `0x${string}`) => secrets.values.get(h);
  const open = (label: string, handles: `0x${string}`[]) => task.run(label, async () => void (await secrets.read(TRADE!, handles)));
  const done = see(d.done);
  const [left, right] = answered ? [see(d.moved), see(d.paid)] : [see(d.shares), seller ? see(d.least) : undefined];
  const shown = [d.shares, d.least, d.done, d.moved, d.paid].filter((h) => h !== zeroHash && secrets.values.has(h));
  const act = (label: string, work: () => Promise<string>) => task.run(label, work);
  return (
    <div className="split">
      <Paper className="offer" label={`${seller ? 'Your sale to' : 'Offer from'} ${other}`} stamps={[{ seed: d.seller, lit: left !== undefined }, { seed: d.buyer, lit: right !== undefined }]}>
        <div className={`cell ${left !== undefined ? 'lit' : ''}`}>
          <div className="cell-top">
            <div>
              <b>{seller ? 'You' : other}</b>
              <span>{answered ? 'Shares sold' : 'Shares for sale'}</span>
            </div>
          </div>
          <div className="cell-end">
            {left !== undefined ? (
              <strong style={{ '--len': Math.max(count(left).length, 7) } as CSSProperties}>
                <Roll value={left} />
              </strong>
            ) : (
              <span className="shut">Sealed, you can open it</span>
            )}
          </div>
        </div>
        <div className={`cell ${right !== undefined ? 'lit' : ''}`}>
          <div className="cell-top">
            <div>
              <b>{seller ? other : 'You'}</b>
              <span>{answered ? 'Paid in total' : seller ? 'The least you would take, a share' : 'Your price'}</span>
            </div>
          </div>
          <div className="cell-end">{right !== undefined ? <Big value={right} /> : <span className="shut">{answered || seller ? 'Sealed, you can open it' : 'Not named yet'}</span>}</div>
        </div>
      </Paper>
      <section className="panel">
        {answered ? (
          <>
            <h2>{done === undefined ? `${seller ? `${other} has answered` : 'Your price is in'}` : done ? 'It is a deal' : 'No deal'}</h2>
            <p>
              {done === undefined
                ? 'The result is sealed. Only the two of you can open it.'
                : done
                  ? seller
                    ? 'The shares went to the buyer and the money is in your test dollars.'
                    : 'The shares are yours. The seller got the price you named.'
                  : seller
                    ? 'Nothing moved. Either the price was below your least, or one side could not deliver. You cannot see what they named.'
                    : 'Nothing moved and your money came back. You cannot see the least they would take.'}
            </p>
          </>
        ) : late(d) ? (
          <>
            <h2>This offer ran out</h2>
            <p>It was open until {day(d.deadline)}. Nothing moved.</p>
          </>
        ) : seller ? (
          <>
            <h2>Waiting for {other}</h2>
            <p>
              Open until {day(d.deadline)}. {d.buyerAdmitted ? 'Send them the company link so they can answer.' : company.isOwner ? 'Allow them above, then send them the company link.' : 'The company’s owner must allow them to hold shares before they can answer.'}
            </p>
          </>
        ) : !d.buyerAdmitted ? (
          <>
            <h2>Waiting for the company</h2>
            <p>{nameOf(company.owner)} must allow you to hold shares here before you can answer. This page updates by itself.</p>
          </>
        ) : left === undefined ? (
          <>
            <h2>First, see how many shares</h2>
            <p>{other} is offering you some shares. Open the count, then name your price.</p>
          </>
        ) : (
          <>
            <h2>Name your price</h2>
            <p>You get one try. You pay the price you name, even if {other} would have taken less. If it is too low, nothing moves and nobody learns it.</p>
          </>
        )}
        <div className="actions">
          {answered && done === undefined && (
            <button className="primary" disabled={!!task.busy} onClick={() => open('Opening the result', [d.done, d.moved, d.paid])}>
              Open the result
            </button>
          )}
          {!answered && !seller && !late(d) && d.buyerAdmitted && left === undefined && (
            <button className="primary" disabled={!!task.busy} onClick={() => open('Opening the count', [d.shares])}>
              Open the share count
            </button>
          )}
          {!answered && !seller && !late(d) && d.buyerAdmitted && left !== undefined && (
            <button className="primary" disabled={frozen} onClick={() => setPricing(true)}>
              Name a price
            </button>
          )}
          {!answered && seller && (
            <>
              {!late(d) && (
                <button className="primary" onClick={() => copyLink(`Link copied. Send it to ${other}`)}>
                  Copy company link
                </button>
              )}
              {left === undefined && (
                <button className="quiet" disabled={!!task.busy} onClick={() => open('Opening your numbers', [d.shares, d.least])}>
                  Open my numbers
                </button>
              )}
              <button
                className="quiet"
                disabled={!!task.busy}
                onClick={() =>
                  act('Taking it back', async () => {
                    await send(me, TRADE!, tradeAbi, 'cancel', [company.address, BigInt(d.number)]);
                    return 'Offer taken back';
                  })
                }
              >
                Take it back
              </button>
            </>
          )}
          {shown.length > 0 && (
            <button className="quiet" onClick={() => secrets.hide(shown)}>
              Hide
            </button>
          )}
        </div>
        <Outcome task={task} />
      </section>
      {pricing && left !== undefined && <Price {...props} shares={left} seller={other} close={() => setPricing(false)} />}
    </div>
  );
}

const SELL = ['Check your holding', 'Let Stub swap them', 'Encrypt both numbers', 'Send the offer'] as const;
const LIST = ['Check your holding', 'Let Stub swap them', 'Encrypt your least price', 'List the shares'] as const;
const LET_IN = 'Allow the buyer';

/** To the marketplace, where anyone can offer, or to one buyer you name. `listed` means the marketplace is asking. */
export function Sell({ me, company, secrets, names, refresh, close, listed }: PageProps & { close: () => void; listed?: () => void }) {
  const task = useTask(refresh);
  const [anyone, setAnyone] = useState(!!MARKET);
  const [to, setTo] = useState('');
  const [name, setName] = useState('');
  const [text, setText] = useState('');
  const [least, setLeast] = useState('');
  const [days, setDays] = useState('7');
  const balance = company.holders.find((h) => h.address === me.address)!.balance;
  const held = secrets.values.get(balance);
  const buyer = isAddress(to.trim()) ? getAddress(to.trim()) : undefined;
  const amount = parseShares(text);
  const price = parsePrice(least);
  const wrong = !anyone && !!to.trim() && !buyer;
  const self = !anyone && buyer === me.address;
  const over = amount !== null && held !== undefined && amount > held;
  const tooHigh = price !== null && price > company.maxPrice;
  const dayCount = Number(days);
  const badDays = !Number.isInteger(dayCount) || dayCount < 1 || dayCount > 29;
  const ready = (anyone || (!!buyer && !self)) && !!amount && !over && !!price && !tooHigh && !badDays;
  const others = company.holders.filter((h) => h.address !== me.address).slice(0, 3);
  // The owner is the one who allows new holders, so an owner selling does it here.
  const steps: readonly string[] = anyone ? LIST : company.isOwner && buyer && !company.holders.some((h) => h.address === buyer) ? [SELL[0], LET_IN, ...SELL.slice(1)] : SELL;
  const list = async () => {
    const ok = await task.run(LIST[0], async (step) => {
      const have = held ?? (await secrets.read(company.address, [balance])).get(balance)!;
      if (amount! > have) throw new Error(`You hold ${count(have)} shares.`);
      step(LIST[1]);
      await send(me, company.address, companyAbi, 'setOperator', [MARKET!, Math.floor(Date.now() / 1000) + 31 * DAY]);
      step(LIST[2]);
      const sealed = await seal(me, MARKET!, price!);
      step(LIST[3]);
      await send(me, MARKET!, marketAbi, 'list', [company.address, amount, Math.floor(Date.now() / 1000) + dayCount * DAY, ...sealed]);
      return 'Listed. Offers will show under Marketplace';
    });
    if (!ok) return;
    listed?.();
    close();
  };
  const submit = async () => {
    if (!ready) return;
    if (anyone) return list();
    if (!buyer) return;
    const ok = await task.run(SELL[0], async (step) => {
      const have = held ?? (await secrets.read(company.address, [balance])).get(balance)!;
      if (amount > have) throw new Error(`You hold ${count(have)} shares.`);
      if (steps.includes(LET_IN)) {
        step(LET_IN);
        await send(me, company.address, companyAbi, 'admit', [buyer, true]);
      }
      step(SELL[1]);
      // Long enough for any offer this contract accepts. It only ever moves shares for offers you make.
      await send(me, company.address, companyAbi, 'setOperator', [TRADE!, Math.floor(Date.now() / 1000) + 31 * DAY]);
      step(SELL[2]);
      const sealed = await seal(me, TRADE!, amount, price);
      step(SELL[3]);
      await send(me, TRADE!, tradeAbi, 'open', [company.address, buyer, Math.floor(Date.now() / 1000) + dayCount * DAY, ...sealed]);
      if (name.trim()) names.rename(buyer, name);
      return 'Offer sent. Give the buyer the company link';
    });
    if (ok) close();
  };
  const busy = !!task.busy;
  return (
    <Pop title="Sell my shares" onClose={close}>
      <Form onSubmit={submit}>
        {MARKET && !listed && (
          <div className="line">
            <span className="line-label">Sell to</span>
            <span className="presets">
              <button type="button" aria-pressed={anyone} disabled={busy} onClick={() => setAnyone(true)}>
                Marketplace
              </button>
              <button type="button" aria-pressed={!anyone} disabled={busy} onClick={() => setAnyone(false)}>
                One buyer
              </button>
            </span>
          </div>
        )}
        {!anyone && (
          <>
        <Line label="Buyer" value={to} onChange={(e) => setTo(e.target.value)} placeholder="0x…" aria-invalid={wrong || self} disabled={busy}>
          {!to &&
            others.map((h) => (
              <button
                key={h.address}
                type="button"
                onClick={() => {
                  setTo(h.address);
                  setName(names.nameOf(h.address));
                }}
              >
                {names.nameOf(h.address) || short(h.address)}
              </button>
            ))}
        </Line>
        <Line label="Name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Orchard" disabled={busy} />
          </>
        )}
        <ShareLine label="Shares" value={text} onText={setText} placeholder="100,000" aria-invalid={over} disabled={busy}>
          {held ? (
            <>
              <button type="button" aria-pressed={amount === held} onClick={() => setText(count(held))}>
                All
              </button>
              <Percent label="Percent of your shares" whole={held} amount={amount} onAmount={(n) => setText(n ? count(n) : '')} disabled={busy} />
            </>
          ) : (
            <button type="button" disabled={busy} onClick={() => task.run('Opening your shares', async () => void (await secrets.read(company.address, [balance])))}>
              See what I hold
            </button>
          )}
        </ShareLine>
        <Line label="Least price" value={least} onChange={(e) => setLeast(e.target.value)} inputMode="decimal" placeholder="0.20 a share" aria-invalid={tooHigh} disabled={busy} />
        <Line label="Open for" value={days} onChange={(e) => setDays(e.target.value.replace(/\D/g, '').slice(0, 2))} inputMode="numeric" aria-invalid={badDays} disabled={busy}>
          {['3', '7', '14'].map((d) => (
            <button key={d} type="button" aria-pressed={days === d} onClick={() => setDays(d)}>
              {d} days
            </button>
          ))}
        </Line>
        {busy && steps.includes(task.busy) ? (
          <Progress steps={steps} now={task.busy} />
        ) : (
          <p className={`glass-note ${wrong || self || over || tooHigh || badDays ? 'bad' : ''}`}>
            {wrong
              ? 'That is not a wallet address.'
              : self
                ? 'That is your own wallet.'
                : over
                  ? `You hold ${count(held!)}.`
                  : tooHigh
                    ? `The most this company can take is ${money(company.maxPrice)} a share.`
                    : badDays
                      ? 'Pick between 1 and 29 days.'
                      : anyone
                        ? 'Everyone can see the company and the share count. Your least price stays sealed, and you choose which offer to accept.'
                        : 'The buyer sees the share count, never your least price. You are paid what they name if it is at least that much. Others can see that you made an offer to this wallet, not the numbers.'}
          </p>
        )}
        <button className="primary" disabled={!ready || busy}>
          {busy ? 'Sealing…' : anyone ? 'List the shares' : 'Send the offer'}
        </button>
        {task.failure && <Outcome task={task} />}
      </Form>
    </Pop>
  );
}

function Price({ me, company, secrets, refresh, deal, shares, seller, close }: PageProps & { deal: Deal; shares: bigint; seller: string; close: () => void }) {
  const task = useTask(refresh);
  const [text, setText] = useState('');
  const [phase, setPhase] = useState<string>(OFFER[0]);
  const price = parsePrice(text);
  const cost = price !== null ? price * shares : undefined;
  const tooHigh = price !== null && price > company.maxPrice;
  const ready = !!cost && !tooHigh;
  const sum = cost && !tooHigh ? money(cost) : '$0.00';
  const mints = cost ? mintsFor(cost) : 1;
  const submit = async () => {
    if (!ready) return;
    const ok = await task.run('Checking your balance', async (step) => {
      await fund({ me, company, secrets }, cost, TRADE!, step, setPhase);
      setPhase(OFFER[2]);
      step('This can take half a minute');
      const sealed = await seal(me, TRADE!, price!);
      setPhase(OFFER[3]);
      step('Approve it in your wallet');
      await send(me, TRADE!, swapAbi, 'answer', [company.address, BigInt(deal.number), ...sealed]);
      return 'Answer sealed. Open the result to see it';
    });
    if (ok) close();
  };
  return (
    <Pop title="Name your price" onClose={close}>
      <div className="pop-split">
        <Paper className="preview" label="Your price" stamps={[{ seed: me.address, lit: ready }]}>
          <div className="cell">
            <div className="cell-top">
              <div>
                <b>Your price</b>
                <span>For {count(shares)} shares from {seller}</span>
              </div>
            </div>
            <div className="cell-end">
              <strong style={{ '--len': Math.max(sum.length, 8) } as CSSProperties}>{sum}</strong>
              <span>in total</span>
            </div>
          </div>
        </Paper>
        <Form onSubmit={submit}>
          <Line label="Price" value={text} onChange={(e) => setText(e.target.value)} inputMode="decimal" placeholder="0.25 a share" aria-invalid={tooHigh} disabled={!!task.busy} />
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
                : `You get one try. Paid in test dollars${LOCAL ? '' : ' on BNB testnet'}, and Stub mints any you are missing.${mints > 1 ? ` That is $1,000,000 at a time, so this can take ${mints} mints.` : ''}`}
            </p>
          )}
          <button className="primary" disabled={!ready || !!task.busy}>
            {task.busy ? 'Sealing…' : 'Seal my price'}
          </button>
          {task.failure && <Outcome task={task} />}
        </Form>
      </div>
    </Pop>
  );
}
