import { useCallback, useEffect, useRef, useState } from 'react';
import { getAddress, isAddress, type Address } from 'viem';
import { Access } from './Access';
import { LOCAL, MARKET, PEOPLE, PEOPLE_AT, REGISTRY, TRADE, browserSession, browserWallets, explain, lastWallet, localSession, onWallet, type BrowserWallet, type Session } from './chain';
import { companyCard, findCompanies, myCompanies, seenCompanies, short, useCompany, useNames, useSecrets, type Company } from './company';
import { Front } from './Front';
import { MarketPage } from './Market';
import { Sale } from './Sale';
import { Shares } from './Shares';
import { Start } from './Start';
import { Trade } from './Trade';
import { Ground, Lens, Paper } from './Sheet';
import { Form, Icon, Toasts, toast } from './ui';
import { CompanyMenu, WalletMenu, WalletPicker } from './Wallet';

export type PageProps = {
  me: Session;
  company: Company;
  secrets: ReturnType<typeof useSecrets>;
  names: ReturnType<typeof useNames>;
  refresh: () => Promise<void>;
};

const TABS = [
  ['shares', 'Shares', Shares],
  ['access', 'Access', Access],
  ['trade', 'Sell shares', Trade],
  ['sale', 'Sell company', Sale],
] as const;
const OPEN_TABS = TABS.filter(([id]) => id !== 'trade' || TRADE);

/** What the current wallet can open, counted from the chain rather than assumed from its role. */
function sight(company: Company | null) {
  if (!company) return 'has no company open';
  if (!company.holders.length) return company.isOwner ? 'owns a company with no shares yet' : 'has nothing to open yet';
  const numbers = [company.total, ...company.holders.map((h) => h.balance)];
  const open = numbers.filter((n) => company.readable.has(n)).length;
  if (open === numbers.length) return 'can open every share count';
  return open ? `can open ${open} of ${numbers.length} share counts` : 'cannot open any share count';
}

export function App() {
  const [me, setMe] = useState<Session | null>(null);
  const [problem, setProblem] = useState('');
  const [tab, setTab] = useState<(typeof TABS)[number][0]>('shares');
  const { address, company, problem: missing, open: openCompany, refresh } = useCompany(me);
  // The marketplace spans every company, so it opens with or without one.
  const inMarket = () => !!MARKET && new URLSearchParams(location.search).has('market');
  const [market, setMarket] = useState(inMarket);
  const open = (next: Address | null) => {
    openCompany(next);
    setMarket(false);
  };
  const show = (on: boolean) => {
    if (on === market) return;
    const at = address ? `company=${address}` : '';
    history.pushState(null, '', on ? `?${at ? `${at}&` : ''}market` : at ? `?${at}` : location.pathname);
    setMarket(on);
  };
  useEffect(() => {
    const back = () => setMarket(inMarket());
    addEventListener('popstate', back);
    return () => removeEventListener('popstate', back);
  }, []);
  const secrets = useSecrets(me);
  const names = useNames();

  const [wallets, setWallets] = useState<BrowserWallet[]>([]);
  const [picking, setPicking] = useState(false);
  const [asking, setAsking] = useState(false);
  const turn = useRef(0);

  const connect = useCallback(async (wallet: BrowserWallet, ask: boolean) => {
    const mine = ++turn.current;
    setProblem('');
    setPicking(false);
    setAsking(ask);
    try {
      const next = await browserSession(wallet.provider, ask);
      if (mine !== turn.current) return;
      if (next) lastWallet.set(wallet.id);
      setMe(next);
    } catch (error) {
      if (mine === turn.current) setProblem(explain(error));
    }
    if (mine === turn.current) setAsking(false);
  }, []);
  const become = useCallback((index: number) => {
    setProblem('');
    toast('');
    localSession(index).then(setMe, () => setProblem('The local chain is not running.'));
  }, []);

  useEffect(() => {
    if (LOCAL) return;
    const add = (wallet: BrowserWallet) => {
      const again = () => {
        if (lastWallet.get()?.id === wallet.id) void connect(wallet, false);
      };
      wallet.provider.on?.('accountsChanged', again);
      wallet.provider.on?.('chainChanged', again);
      setWallets(browserWallets());
      again();
    };
    const stop = onWallet(add);
    // Older wallets never announce themselves.
    const old = browserWallets()[0];
    if (old?.id === 'injected') add(old);
    return stop;
  }, [connect]);

  const start = () => {
    if (LOCAL) return become(0);
    if (wallets.length > 1) setPicking(true);
    else if (wallets[0]) void connect(wallets[0], true);
  };
  const disconnect = () => {
    turn.current++;
    lastWallet.forget();
    secrets.forget();
    // Also drop the saved permission to open numbers, so the next person at this browser starts clean.
    me?.zama.permits.clear().catch(console.error);
    setMe(null);
    setProblem('');
    setTab('shares');
    toast('Wallet disconnected');
  };
  useEffect(() => {
    // On a phone the tabs scroll sideways.
    document.querySelector('.rail [aria-current]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    document.title = market ? 'Marketplace on Stub' : company ? `${company.name} on Stub` : 'Stub';
  }, [company, market, tab]);

  if (!REGISTRY)
    return (
      <main className="alone">
        <h1>Stub is not deployed yet</h1>
        <p className="lede">This build has no contract address, so there is nothing to show.</p>
      </main>
    );

  const Page = TABS.find(([id]) => id === tab)![2];
  const stale = !!company && company.viewer !== me?.address;
  const rail = !!me && (!!company || !!MARKET);
  const hasWallet = LOCAL || wallets.length > 0;
  return (
    <div className={`app ${rail ? 'has-rail' : ''} ${LOCAL && me ? 'has-lens' : ''} ${me ? '' : 'at-front'}`}>
      {me && <Ground />}
      {rail && (
        <nav className="rail" aria-label="Pages">
          {company && OPEN_TABS.map(([id, label]) => (
            <button key={id} onClick={() => (show(false), setTab(id))} aria-current={!market && tab === id ? 'page' : undefined}>
              <Icon name={id} />
              <span>{label}</span>
            </button>
          ))}
          {MARKET && (
            <button onClick={() => show(true)} aria-current={market ? 'page' : undefined}>
              <Icon name="market" />
              <span>Marketplace</span>
            </button>
          )}
          <button className="last" onClick={() => open(null)} aria-current={!market && !address ? 'page' : undefined}>
            <Icon name="switch" />
            <span>Companies</span>
          </button>
        </nav>
      )}
      <div className="body">
        <header className="top">
          <button className="mark" onClick={() => open(null)} aria-label="Stub, all companies">
            <img src="/stub.svg" alt="" width="26" height="26" />
            Stub
          </button>
          <div className="top-end">
            {company && !market && <CompanyMenu key={company.address} company={company} />}
            {LOCAL && <span className="demo">Local demo, test wallets</span>}
            {me ? (
              <WalletMenu address={me.address} onDisconnect={disconnect} />
            ) : (
              hasWallet && (
                <button className="connect" onClick={start}>
                  Connect
                </button>
              )
            )}
          </div>
        </header>
        {!me ? (
          <Front problem={problem} start={start} busy={asking} hasWallet={hasWallet} action={LOCAL ? 'Try the demo' : 'Connect wallet'} />
        ) : market ? (
          <main key={`market${me.address}`}>
            <MarketPage {...{ me, secrets, names, company }} openDeal={(a) => (open(a), setTab('trade'))} />
          </main>
        ) : !address ? (
          <Companies me={me} open={open} />
        ) : company ? (
          // Shares stays mounted between viewpoints, so stubs light up and go dark in place.
          <main key={tab === 'shares' ? company.address : tab + company.viewer} className={stale ? 'stale' : ''} inert={stale}>
            {company.soldIt && tab !== 'sale' && (
              <p className="banner">
                <b>You sold this company.</b> {names.nameOf(company.owner) || short(company.owner)} owns it now and decides who can look. You can still open the numbers as they were at the sale, until they change.
              </p>
            )}
            <Page {...{ me, company, secrets, names, refresh }} />
          </main>
        ) : (
          <main className="alone">
            <p role="status">{missing || 'Opening the company…'}</p>
            {missing && (
              <button className="quiet" onClick={() => open(null)}>
                Go to companies
              </button>
            )}
          </main>
        )}
      </div>
      {LOCAL && me && (
        <Lens
          floating
          value={me.label}
          onChange={(id) => become(PEOPLE.indexOf(id as (typeof PEOPLE)[number]))}
          people={PEOPLE.map((p, i) => ({ id: p, name: p, seed: PEOPLE_AT[i]!, sees: stale ? 'is being checked' : sight(company) }))}
        />
      )}
      {picking && <WalletPicker wallets={wallets} onPick={(w) => void connect(w, true)} onClose={() => setPicking(false)} />}
      <Toasts />
    </div>
  );
}

type Card = Awaited<ReturnType<typeof companyCard>> & { role: string };
const PER_SHEET = 4;

function Companies({ me, open }: { me: Session; open: (a: Address) => void }) {
  const [list, setList] = useState<Card[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [link, setLink] = useState('');
  const [starting, setStarting] = useState(false);

  useEffect(() => {
    let stop = false;
    setList(null);
    setFailed(false);
    setStarting(false);
    Promise.all([findCompanies(me.address), myCompanies(me.address)])
      .then(([started, held]) => {
        const all = [...new Set([...[...started].reverse(), ...held.map((c) => c.address), ...seenCompanies(me.address)])];
        const role = (address: Address) => {
          const now = held.find((c) => c.address === address);
          if (started.includes(address)) return now?.owns === false || !now ? 'You sold it' : 'You started it';
          return now?.owns ? 'You own it' : now ? 'You hold shares' : 'Opened from a link';
        };
        return Promise.all(all.map(async (address) => ({ ...(await companyCard(address)), role: role(address) })));
      })
      .then(
        (all) => stop || setList(all),
        () => stop || setFailed(true),
      );
    return () => {
      stop = true;
    };
  }, [me]);
  const target = /0x[0-9a-fA-F]{40}/.exec(link)?.[0];
  const first = !!list && !list.length;
  const invite = (
    <Form onSubmit={() => target && isAddress(target) && open(getAddress(target))}>
      <div className="invite">
        <input aria-label="Company link or address" value={link} onChange={(e) => setLink(e.target.value)} placeholder="Invited? Paste the company link" autoComplete="off" spellCheck={false} />
        <button className="quiet" disabled={!target}>
          Open
        </button>
      </div>
    </Form>
  );

  if (first || starting)
    return (
      <main className="first">
        <Start me={me} open={open} onBack={first ? undefined : () => setStarting(false)} />
        {first && invite}
      </main>
    );
  return (
    <main>
      <div className="title">
        <h1>Companies</h1>
        {!!list && (
          <div className="actions">
            {invite}
            <button className="primary" onClick={() => setStarting(true)}>
              New company
            </button>
          </div>
        )}
      </div>
      {failed ? (
        <p className="empty">Could not reach BNB Chain. Reload to try again.</p>
      ) : !list ? (
        <p className="empty">Looking…</p>
      ) : (
        Array.from({ length: Math.ceil(list.length / PER_SHEET) }, (_, i) => <Booklet key={i} cards={list.slice(i * PER_SHEET, (i + 1) * PER_SHEET)} open={open} />)
      )}
    </main>
  );
}

/** Companies as one perforated sheet. The stub under the pointer lights up. */
function Booklet({ cards, open }: { cards: Card[]; open: (a: Address) => void }) {
  const [over, setOver] = useState(-1);
  return (
    <Paper className="booklet" label="Companies" stamps={cards.map((c, i) => ({ seed: c.address, lit: i === over }))}>
      {cards.map((c, i) => (
        <button
          key={c.address}
          className="cell"
          onClick={() => open(c.address)}
          onPointerEnter={() => setOver(i)}
          onPointerLeave={() => setOver(-1)}
          onFocus={() => setOver(i)}
          onBlur={() => setOver(-1)}
        >
          <span className="cell-top">
            <span>{c.symbol}</span>
            <span className="role">{c.role}</span>
          </span>
          <span className="cell-end">
            <b>{c.name}</b>
            <span>{c.holders === 1 ? '1 holder' : c.holders ? `${c.holders} holders` : 'No shares yet'}</span>
          </span>
        </button>
      ))}
    </Paper>
  );
}
