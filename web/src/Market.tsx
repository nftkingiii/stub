import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { zeroHash, type Address, type Hex } from 'viem';
import { companyAbi, marketAbi, tradeAbi } from './abi';
import { DOLLAR, LOCAL, MARKET, TRADE, bulk, mintsFor, reader, seal, send, tokenAbi, type Session } from './chain';
import { TRADE_STATE, allCompanies, companyCard, count, day, loadCompany, money, myCompanies, parsePrice, short, type Company, type RawTrade, type useNames, type useSecrets } from './company';
import { OFFER, fund } from './Sale';
import { Paper } from './Sheet';
import { Sell } from './Trade';
import { Form, Line, Outcome, Pop, Progress, Who, useTask } from './ui';

const LISTING = { open: 0, sold: 1, cancelled: 2 } as const;
const BID = { waiting: 0, accepted: 1, returned: 2 } as const;
type RawListing = { company: Address; seller: Address; shares: bigint; deadline: number; state: number; least: Hex };
type RawBid = { buyer: Address; madeAt: number; state: number; price: Hex; shown: Hex; held: Hex; moved: Hex; paid: Hex };

// Accepting runs through the company, so its refusals can come back through this contract.
const swapAbi = [...marketAbi, ...companyAbi.filter((x) => x.type === 'error' && !marketAbi.some((t) => t.type === 'error' && t.name === x.name))];
const NEWEST = 60n;
const PER_SHEET = 4;

async function loadMarket(me: Address) {
  const get = <T,>(functionName: string, args: unknown[] = []) => reader.readContract({ address: MARKET!, abi: marketAbi, functionName, args } as never) as Promise<T>;
  const total = await get<bigint>('count');
  const start = total > NEWEST ? total - NEWEST : 0n;
  const [[raw, bids], dollars] = await Promise.all([
    get<readonly [readonly RawListing[], readonly (readonly RawBid[])[]]>('page', [start, NEWEST]),
    reader.readContract({ address: DOLLAR!, abi: tokenAbi, functionName: 'confidentialBalanceOf', args: [me] }),
  ]);
  const of = <T,>(address: Address, functionName: string, args: unknown[] = []) => reader.readContract({ address, abi: companyAbi, functionName, args } as never) as Promise<T>;
  const companies = new Map(
    await Promise.all(
      [...new Set(raw.map((l) => l.company))].map(async (address) => {
        const [name, symbol, owner, maxPrice] = await Promise.all([of<string>(address, 'name'), of<string>(address, 'symbol'), of<Address>(address, 'owner'), of<bigint>(address, 'maxPrice')]);
        return [address, { address, name, symbol, owner, maxPrice }] as const;
      }),
    ),
  );
  const listings = await Promise.all(
    raw.map(async (l, i) => ({
      ...l,
      id: start + BigInt(i),
      company: companies.get(l.company)!,
      live: l.state === LISTING.open && l.deadline * 1000 > Date.now(),
      bids: await Promise.all(bids[i]!.map(async (b, number) => ({ ...b, number, admitted: b.state !== BID.waiting || (await of<boolean>(l.company, 'admitted', [b.buyer])) }))),
    })),
  );
  return { viewer: me, dollars, listings: listings.reverse(), deals: TRADE ? await loadDeals(me) : [] };
}

/** Shares offered straight to one wallet, across every company, so a buyer does not need the company's link. */
async function loadDeals(me: Address) {
  const found = await Promise.all(
    (await allCompanies()).map(async (address) => {
      const trades = (await bulk.readContract({ address: TRADE!, abi: tradeAbi, functionName: 'tradesOf', args: [address] })) as readonly RawTrade[];
      const mine = trades.map((t, i) => ({ ...t, number: i + 1, late: t.state === TRADE_STATE.open && t.deadline * 1000 < Date.now() })).filter((t) => t.state !== TRADE_STATE.cancelled && (t.buyer === me || t.seller === me));
      if (!mine.length) return [];
      const name = await bulk.readContract({ address, abi: companyAbi, functionName: 'name' });
      return mine.map((t) => ({ ...t, company: { address, name } }));
    }),
  );
  return found.flat().sort((a, b) => b.deadline - a.deadline);
}
type Market = Awaited<ReturnType<typeof loadMarket>>;
type Listing = Market['listings'][number];
type Bid = Listing['bids'][number];
type Deal = Market['deals'][number];
type Props = { me: Session; secrets: ReturnType<typeof useSecrets>; names: ReturnType<typeof useNames>; company: Company | null; openDeal: (company: Address) => void };
type Inner = Props & { market: Market; refresh: () => Promise<void>; nameOf: (a: Address) => string };

const VIEWS = ['For sale', 'My listings', 'My offers'] as const;

/** Every open listing across all companies, and both sides of the ones you are part of. */
export function MarketPage(props: Props) {
  const { me, names, company } = props;
  const [market, setMarket] = useState<Market | null>(null);
  const [failed, setFailed] = useState(false);
  const [view, setView] = useState<(typeof VIEWS)[number]>('For sale');
  const [selling, setSelling] = useState(false);
  const latest = useRef(0);
  const refresh = useCallback(async () => {
    const run = ++latest.current;
    try {
      const next = await loadMarket(me.address);
      if (run !== latest.current) return;
      setMarket(next);
      setFailed(false);
    } catch (error) {
      console.error(error);
      if (run === latest.current) setFailed(true);
    }
  }, [me]);
  useEffect(() => {
    void refresh();
    const timer = setInterval(() => document.hidden || void refresh(), LOCAL ? 3000 : 8000);
    return () => {
      clearInterval(timer);
      latest.current++;
    };
  }, [refresh]);

  const now = market?.viewer === me.address ? market : null;
  const nameOf = (a: Address) => (a === me.address ? 'You' : names.nameOf(a) || short(a));
  const listings = now?.listings ?? [];
  const mine = listings.filter((l) => l.seller === me.address);
  const offers = listings.flatMap((listing) => listing.bids.filter((b) => b.buyer === me.address).map((bid) => ({ listing, bid }))).sort((a, b) => b.bid.madeAt - a.bid.madeAt);
  const knocks = listings.filter((l) => l.live && l.company.owner === me.address && l.seller !== me.address).flatMap((l) => l.bids.filter((b) => !b.admitted).map((b) => ({ company: l.company, buyer: b.buyer })));
  const knocking = [...new Map(knocks.map((k) => [k.company.address + k.buyer, k])).values()];
  const deals = now?.deals ?? [];
  const toMe = deals.filter((d) => d.buyer === me.address);
  const fromMe = deals.filter((d) => d.seller === me.address);
  const fresh = toMe.filter((d) => d.state === TRADE_STATE.open && !d.late);
  const sizes = { 'For sale': listings.filter((l) => l.live).length, 'My listings': mine.length + fromMe.length, 'My offers': offers.length + toMe.length };
  const inner = now && { ...props, market: now, refresh, nameOf };
  return (
    <>
      <div className="title">
        <div>
          <h1>Marketplace</h1>
          <p className="lede">Everyone sees how many shares are for sale. Least prices and offers stay sealed, and a seller only sees an offer that reaches their least.</p>
        </div>
        <div className="actions">
          <button className="primary" onClick={() => setSelling(true)}>
            List my shares
          </button>
        </div>
      </div>
      <div className="seg" role="group" aria-label="Show">
        {VIEWS.map((v) => (
          <button key={v} aria-pressed={view === v} onClick={() => setView(v)}>
            {v}
            {sizes[v] > 0 && <span>{sizes[v]}</span>}
          </button>
        ))}
      </div>
      {fresh.map((d) => (
        <div key={d.company.address + d.number} className="banner with-action">
          <p>
            <b>
              {nameOf(d.seller)} offered you {d.company.name} shares.
            </b>{' '}
            Only you can answer. Open until {day(d.deadline)}.
          </p>
          <button className="primary" onClick={() => props.openDeal(d.company.address)}>
            See the offer
          </button>
        </div>
      ))}
      {inner && knocking.map((k) => <Knock key={k.company.address + k.buyer} {...inner} {...k} />)}
      {!inner ? (
        <p className="empty">{failed ? 'Could not reach BNB Chain. Trying again.' : 'Looking…'}</p>
      ) : view === 'For sale' ? (
        <ForSale {...inner} listings={listings.filter((l) => l.live)} toOffers={() => setView('My offers')} />
      ) : view === 'My listings' ? (
        mine.length || fromMe.length ? (
          <div className="deals">
            {mine.map((l) => (
              <MyListing key={String(l.id)} {...inner} listing={l} />
            ))}
            <Direct title="Offered to one buyer" deals={fromMe} {...inner} />
          </div>
        ) : (
          <p className="empty">You have not listed any shares yet.</p>
        )
      ) : offers.length || toMe.length ? (
        <div className="deals">
        {offers.length > 0 && <section className="panel">
          <ul className="rows bids">
            {offers.map(({ listing, bid }) => (
              <MyOffer key={`${listing.id}-${bid.number}`} {...inner} listing={listing} bid={bid} />
            ))}
          </ul>
        </section>}
        <Direct title="Offered to you" deals={toMe} {...inner} />
        </div>
      ) : (
        <p className="empty">You have not made any offers yet. Pick a listing under For sale.</p>
      )}
      {selling && <ListShares {...props} company={company} refresh={refresh} close={() => setSelling(false)} done={() => setView('My listings')} />}
    </>
  );
}

/** Private sales between two wallets. They are answered inside the company, so each row leads there. */
function Direct({ title, deals, me, nameOf, openDeal }: Inner & { title: string; deals: Deal[] }) {
  if (!deals.length) return null;
  return (
    <section className="panel">
      <h2>{title}</h2>
      <ul className="rows bids">
        {deals.map((d) => (
          <li key={d.company.address + d.number}>
            <Who address={d.company.address} name={d.company.name} note={d.seller === me.address ? `To ${nameOf(d.buyer)}` : `From ${nameOf(d.seller)}`} />
            <span className="num">{d.state === TRADE_STATE.answered ? 'Answered. The result is sealed' : d.late ? 'Ran out' : d.seller === me.address ? 'Waiting for their answer' : 'Waiting for your answer'}</span>
            <span className="actions">
              <button className={d.state === TRADE_STATE.open && !d.late && d.buyer === me.address ? 'primary' : 'quiet'} onClick={() => openDeal(d.company.address)}>
                {d.state === TRADE_STATE.answered ? 'See the result' : 'See the offer'}
              </button>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function ForSale(props: Inner & { listings: Listing[]; toOffers: () => void }) {
  const { me, listings, nameOf, toOffers } = props;
  const [over, setOver] = useState<bigint | null>(null);
  const [picked, setPicked] = useState<Listing | null>(null);
  const waiting = (l: Listing) => l.bids.some((b) => b.buyer === me.address && b.state === BID.waiting);
  if (!listings.length) return <p className="empty">Nothing is for sale right now. Be the first to list some shares.</p>;
  return (
    <>
      {Array.from({ length: Math.ceil(listings.length / PER_SHEET) }, (_, i) => listings.slice(i * PER_SHEET, (i + 1) * PER_SHEET)).map((sheet) => (
        <Paper key={String(sheet[0]!.id)} className="booklet market" label="Shares for sale" stamps={sheet.map((l) => ({ seed: l.company.address, lit: over === l.id }))}>
          {sheet.map((l) => {
            const own = l.seller === me.address;
            const n = l.bids.filter((b) => b.state === BID.waiting).length;
            return (
              <button
                key={String(l.id)}
                className="cell"
                disabled={own}
                onClick={() => (waiting(l) ? toOffers() : setPicked(l))}
                onPointerEnter={() => setOver(l.id)}
                onPointerLeave={() => setOver(null)}
                onFocus={() => setOver(l.id)}
                onBlur={() => setOver(null)}
              >
                <span className="cell-top">
                  <span>
                    <b>{l.company.name}</b>
                    <span>{own ? 'Your listing' : `From ${nameOf(l.seller)}`}</span>
                  </span>
                </span>
                <span className="cell-end">
                  <strong style={{ '--len': Math.max(count(l.shares).length, 9) } as CSSProperties}>{count(l.shares)}</strong>
                  <span>shares, until {day(l.deadline)}</span>
                  <span>{n === 1 ? '1 sealed offer' : n ? `${n} sealed offers` : 'No offers yet'}</span>
                  {!own && <span className="go">{waiting(l) ? 'See my offer' : 'Make an offer'}</span>}
                </span>
              </button>
            );
          })}
        </Paper>
      ))}
      {picked && <MakeOffer {...props} listing={picked} close={() => setPicked(null)} />}
    </>
  );
}

function MakeOffer({ me, secrets, market, refresh, nameOf, listing: l, close, toOffers }: Inner & { listing: Listing; close: () => void; toOffers: () => void }) {
  const task = useTask(refresh);
  const [text, setText] = useState('');
  const [phase, setPhase] = useState<string>(OFFER[0]);
  const price = parsePrice(text);
  const cost = price !== null ? price * l.shares : undefined;
  const tooHigh = price !== null && price > l.company.maxPrice;
  const ready = !!cost && !tooHigh;
  const sum = ready ? money(cost) : '$0.00';
  const mints = ready ? mintsFor(cost) : 1;
  const submit = async () => {
    if (!ready) return;
    const ok = await task.run('Checking your balance', async (step) => {
      await fund({ me, company: market, secrets }, cost, MARKET!, step, setPhase);
      setPhase(OFFER[2]);
      step('This can take half a minute');
      const sealed = await seal(me, MARKET!, price!);
      setPhase(OFFER[3]);
      step('Approve it in your wallet');
      await send(me, MARKET!, marketAbi, 'offer', [l.id, ...sealed]);
      return 'Offer sealed and sent';
    });
    if (!ok) return;
    close();
    toOffers();
  };
  return (
    <Pop title="Make an offer" onClose={close}>
      <div className="pop-split roomy">
        <Paper className="preview" label="Your offer" stamps={[{ seed: l.company.address, lit: ready }]}>
          <div className="cell">
            <div className="cell-top">
              <div>
                <b>{l.company.name}</b>
                <span>
                  {count(l.shares)} shares from {nameOf(l.seller)}
                </span>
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
                ? `The most this company can take is ${money(l.company.maxPrice)} a share.`
                : `The seller sees your price only if it reaches their least. Others see that you made an offer, not the price. The money is held until the seller decides, and you can take it back before then. Paid in test dollars${LOCAL ? '' : ' on BNB testnet'}, and Stub mints any you are missing.${mints > 1 ? ` This needs ${mints} mints.` : ''}`}
            </p>
          )}
          <button className="primary" disabled={!ready || !!task.busy}>
            {task.busy ? 'Sealing…' : 'Seal my offer'}
          </button>
          {task.failure && <Outcome task={task} />}
        </Form>
      </div>
    </Pop>
  );
}

function MyListing({ me, secrets, refresh, nameOf, names, listing: l }: Inner & { listing: Listing }) {
  const task = useTask(refresh);
  const waiting = l.bids.filter((b) => b.state === BID.waiting);
  const sold = l.bids.find((b) => b.state === BID.accepted);
  const sealed = l.live ? waiting.map((b) => b.shown).filter((h) => !secrets.values.has(h)) : [];
  const least = secrets.values.get(l.least);
  const moved = sold && secrets.values.get(sold.moved);
  const paid = sold && secrets.values.get(sold.paid);
  const owner = l.company.owner === me.address;
  const best = waiting.reduce((top, b) => ((secrets.values.get(b.shown) ?? 0n) > top ? secrets.values.get(b.shown)! : top), 0n);
  const accept = (b: Bid) =>
    task.run('Accepting the offer', async (step) => {
      if (!b.admitted) {
        step('Allowing the buyer to hold shares');
        await send(me, l.company.address, companyAbi, 'admit', [b.buyer, true]);
        step('Accepting the offer');
      }
      await send(me, MARKET!, swapAbi, 'accept', [l.id, BigInt(b.number)]);
      return 'Accepted. Open the result to see the money';
    });
  return (
    <section className="panel listing">
      <div className="listing-top">
        <div>
          <h2>
            {count(l.shares)} {l.company.name} shares
          </h2>
          <p className="lede">
            {sold ? `You accepted ${nameOf(sold.buyer)}` : l.state === LISTING.cancelled ? 'Taken down' : l.live ? `Open until ${day(l.deadline)}` : 'Ran out, nothing sold'}
            {l.live && (least !== undefined ? `. The least you would take is ${money(least)} a share.` : '. Your least price is sealed.')}
          </p>
        </div>
        <div className="actions">
          {sealed.length > 0 && (
            <button className="primary" disabled={!!task.busy} onClick={() => task.run('Opening the offers', async () => void (await secrets.read(MARKET!, sealed)))}>
              {sealed.length === 1 ? 'Open the offer' : `Open ${sealed.length} offers`}
            </button>
          )}
          {sold && moved === undefined && (
            <button className="primary" disabled={!!task.busy} onClick={() => task.run('Opening the result', async () => void (await secrets.read(MARKET!, [sold.moved, sold.paid])))}>
              Open the result
            </button>
          )}
          {l.live && least === undefined && (
            <button className="quiet" disabled={!!task.busy} onClick={() => task.run('Opening your price', async () => void (await secrets.read(MARKET!, [l.least])))}>
              Open my price
            </button>
          )}
          {l.live && (
            <button
              className="quiet"
              disabled={!!task.busy}
              onClick={() =>
                task.run('Taking it down', async () => {
                  await send(me, MARKET!, marketAbi, 'cancel', [l.id]);
                  return 'Listing taken down';
                })
              }
            >
              Take it down
            </button>
          )}
        </div>
      </div>
      {moved !== undefined && paid !== undefined && (
        <p className="banner">{moved ? <><b>It is a deal.</b> {money(paid)} is in your test dollars.</> : <><b>Nothing moved.</b> You may not have held enough shares. The buyer got their money back.</>}</p>
      )}
      {l.live && (
        <ul className="rows bids">
          {waiting.map((b) => {
            const shown = secrets.values.get(b.shown);
            const blocked = !b.admitted && !owner;
            return (
              <li key={b.number}>
                <Who address={b.buyer} name={names.nameOf(b.buyer)} note={blocked ? `The company’s owner must allow them first` : `Offered ${day(b.madeAt)}`} />
                <span className="num">
                  {shown === undefined ? 'Sealed, you can open it' : shown ? <><b>{money(shown)}</b> a share, {money(shown * l.shares)} in total{waiting.length > 1 && shown === best ? '. Highest' : ''}</> : 'Below your least, or not paid for'}
                </span>
                <span className="actions">
                  {!!shown && (
                    <button className="primary" disabled={!!task.busy || blocked} onClick={() => accept(b)}>
                      Accept
                    </button>
                  )}
                  <button
                    className="quiet"
                    disabled={!!task.busy}
                    onClick={() =>
                      task.run('Declining', async () => {
                        await send(me, MARKET!, marketAbi, 'takeBack', [l.id, BigInt(b.number)]);
                        return 'Declined. Their money went back';
                      })
                    }
                  >
                    Decline
                  </button>
                </span>
              </li>
            );
          })}
          {!waiting.length && <li className="empty">No offers yet. Buyers find this under Marketplace.</li>}
        </ul>
      )}
      <Outcome task={task} />
    </section>
  );
}

function MyOffer({ me, secrets, refresh, nameOf, listing: l, bid: b }: Inner & { listing: Listing; bid: Bid }) {
  const task = useTask(refresh);
  const price = secrets.values.get(b.price);
  const moved = secrets.values.get(b.moved);
  const ended = b.state === BID.waiting && !l.live;
  const status =
    b.state === BID.returned
      ? 'Ended. Your money came back'
      : b.state === BID.accepted
        ? moved === undefined
          ? 'Accepted. The result is sealed'
          : moved
            ? 'It is a deal. The shares are yours'
            : 'Accepted, but nothing moved. Your money came back'
        : ended
          ? l.state === LISTING.sold
            ? 'Sold to someone else. Take your money back'
            : 'The listing ended. Take your money back'
          : b.admitted
            ? 'Waiting for the seller'
            : 'Waiting. The company’s owner must allow you to hold shares';
  const open = (label: string, handles: Hex[]) => task.run(label, async () => void (await secrets.read(MARKET!, handles.filter((h) => h !== zeroHash))));
  return (
    <li>
      <Who address={l.company.address} name={l.company.name} note={`${count(l.shares)} shares from ${nameOf(l.seller)}`} />
      <span className="num">
        {status}
        {price !== undefined && <small>You offered {money(price)} a share</small>}
        <Outcome task={task} />
      </span>
      <span className="actions">
        {b.state === BID.accepted && moved === undefined ? (
          <button className="primary" disabled={!!task.busy} onClick={() => open('Opening the result', [b.price, b.moved])}>
            Open the result
          </button>
        ) : (
          price === undefined && (
            <button className="quiet" disabled={!!task.busy} onClick={() => open('Opening your price', [b.price])}>
              Open my price
            </button>
          )
        )}
        {b.state === BID.waiting && (
          <button
            className={ended ? 'primary' : 'quiet'}
            disabled={!!task.busy}
            onClick={() =>
              task.run('Taking it back', async () => {
                await send(me, MARKET!, marketAbi, 'takeBack', [l.id, BigInt(b.number)]);
                return 'Your money is back in your test dollars';
              })
            }
          >
            {ended ? 'Take my money back' : 'Take it back'}
          </button>
        )}
      </span>
    </li>
  );
}

/** The company decides who may hold its shares, so its owner lets a new buyer in. */
function Knock({ me, refresh, nameOf, company, buyer }: Omit<Inner, 'company'> & { company: Listing['company']; buyer: Address }) {
  const task = useTask(refresh);
  return (
    <div className="banner with-action">
      <p>
        <b>
          {nameOf(buyer)} made an offer for {company.name} shares.
        </b>{' '}
        They cannot hold shares until you allow it. You will not see the price.
      </p>
      <button
        className="primary"
        disabled={!!task.busy}
        onClick={() =>
          task.run('Allowing them', async () => {
            await send(me, company.address, companyAbi, 'admit', [buyer, true]);
            return `${nameOf(buyer)} can now hold shares`;
          })
        }
      >
        {task.busy ? 'Allowing…' : `Allow ${nameOf(buyer)}`}
      </button>
      {task.failure && <Outcome task={task} />}
    </div>
  );
}

/** Selling starts from a company you hold. With none open, pick one first. */
function ListShares({ me, secrets, names, company, refresh, close, done }: Props & { refresh: () => Promise<void>; close: () => void; done: () => void }) {
  const [from, setFrom] = useState<Company | null>(company && company.viewer === me.address && company.holders.some((h) => h.address === me.address) ? company : null);
  const [list, setList] = useState<{ address: Address; name: string }[] | null>(null);
  const task = useTask();
  useEffect(() => {
    if (from) return;
    let stop = false;
    void (async () => {
      const held = (await myCompanies(me.address)).filter((c) => c.holds);
      const cards = await Promise.all(held.map((c) => companyCard(c.address)));
      if (!stop) setList(cards);
    })().catch(() => stop || setList([]));
    return () => {
      stop = true;
    };
  }, [me, from]);
  if (from) return <Sell {...{ me, secrets, names, refresh, close }} company={from} listed={done} />;
  return (
    <Pop title="List my shares" onClose={close}>
      {!list ? (
        <p className="glass-note">Looking for companies you hold shares in…</p>
      ) : list.length ? (
        <ul className="rows pick">
          {list.map((c) => (
            <li key={c.address}>
              <Who address={c.address} name={c.name} />
              <button className="quiet" disabled={!!task.busy} onClick={() => task.run('Opening it', async () => setFrom(await loadCompany(c.address, me.address)))}>
                Sell from this one
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="glass-note">You do not hold shares in any company yet.</p>
      )}
      <Outcome task={task} />
    </Pop>
  );
}
