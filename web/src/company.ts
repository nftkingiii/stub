import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getAddress, getContractAddress, isAddress, zeroAddress, zeroHash, type Address, type Hex } from 'viem';
import { companyAbi, eligibilityAbi, registryAbi, tradeAbi } from './abi';
import { ACL, DOLLAR, LOCAL, REGISTRY, TRADE, aclAbi, bulk, reader, tokenAbi, wakeLocalChain, type Session } from './chain';

export const STAGE = { none: 0, invited: 1, offered: 2, accepted: 3 } as const;

/** One holder selling some shares to one buyer. `state` is 0 while open, 1 once answered, 2 if taken back. */
export const TRADE_STATE = { open: 0, answered: 1, cancelled: 2 } as const;
export type RawTrade = { seller: Address; buyer: Address; deadline: number; state: number; shares: Hex; least: Hex; price: Hex; done: Hex; moved: Hex; paid: Hex };

export async function loadCompany(address: Address, me: Address) {
  const get = <T,>(functionName: string, args: unknown[] = []) =>
    reader.readContract({ address, abi: companyAbi, functionName, args } as never) as Promise<T>;
  const [name, symbol, owner, authorised, maxPrice, total, holders, certificates, views, proofs, offer, bids, eligibleOnly, eligibility, saleId, rawTrades, founded] = await Promise.all([
    get<string>('name'),
    get<string>('symbol'),
    get<Address>('owner'),
    get<bigint>('authorisedShares'),
    get<bigint>('maxPrice'),
    get<Hex>('confidentialTotalSupply'),
    get<readonly Address[]>('holders'),
    get<readonly { holder: Address; issuedAt: number; shares: Hex }[]>('certificates'),
    get<readonly { viewer: Address; subject: Address; openedBy: Address; openedAt: number; handle: Hex; purpose: string }[]>('views'),
    get<readonly { viewer: Address; holder: Address; provenAt: number; atLeast: Hex; answer: Hex; purpose: string }[]>('proofs'),
    get<{ stage: number; buyer: Address; deadline: number; placed: number; paidCount: number; price: Hex; escrow: Hex; funded: Hex; counted: number; result: Hex }>('currentOffer'),
    get<readonly { buyer: Address; placed: boolean; price: Hex; escrow: Hex }[]>('bids'),
    get<boolean>('eligibleOnly'),
    get<Address>('eligibility'),
    get<bigint>('saleId'),
    TRADE ? (reader.readContract({ address: TRADE, abi: tradeAbi, functionName: 'tradesOf', args: [address] }) as Promise<readonly RawTrade[]>) : [],
    findCompanies(me),
  ]);
  const list = <T,>(functionName: string, args: unknown[] = []) =>
    reader.readContract({ address: eligibility, abi: eligibilityAbi, functionName, args } as never) as Promise<T>;
  const [balances, paid, minimums, dollars, approved, admitted, codes, checker, eligible, welcome] = await Promise.all([
    Promise.all(holders.map((h) => get<Hex>('confidentialBalanceOf', [h]))),
    Promise.all(holders.map((h) => get<bigint>('paidInSale', [h]))),
    Promise.all(holders.map((h) => get<Hex>('minimumOf', [h]))),
    reader.readContract({ address: DOLLAR!, abi: tokenAbi, functionName: 'confidentialBalanceOf', args: [me] }),
    reader.readContract({ address: DOLLAR!, abi: tokenAbi, functionName: 'isOperator', args: [me, address] }),
    get<boolean>('admitted', [me]),
    list<readonly bigint[]>('codes'),
    list<Address>('checker'),
    Promise.all(bids.map((b) => list<boolean>('isEligible', [address, b.buyer]))),
    Promise.all(rawTrades.map((t) => get<boolean>('admitted', [t.buyer]))),
  ]);
  const handles = [...new Set([total, ...balances, ...certificates.map((c) => c.shares), ...views.map((v) => v.handle), ...proofs.flatMap((p) => [p.atLeast, p.answer]), ...minimums, offer.price, offer.escrow, ...bids.flatMap((b) => [b.price, b.escrow]), ...rawTrades.flatMap((t) => [t.shares, t.least, t.price, t.done, t.moved, t.paid])])].filter((h) => h !== zeroHash);
  const allowed = await Promise.all(
    handles.map((h) => reader.readContract({ address: ACL, abi: aclAbi, functionName: 'persistAllowed', args: [h, me] })),
  );
  const readable = new Set(handles.filter((_, i) => allowed[i]));
  if (dollars !== zeroHash) readable.add(dollars);
  return {
    viewer: me, address, name, symbol, owner, authorised, maxPrice, total, certificates, views, proofs, offer, eligibleOnly, eligibility, codes, saleId, dollars, approved, admitted, readable,
    holders: holders.map((h, i) => ({ address: h, balance: balances[i]!, minimum: minimums[i]!, paid: saleId > 0n && paid[i] === saleId })),
    isOwner: owner === me,
    /** Started it, then sold it. */
    soldIt: owner !== me && founded.includes(address),
    trades: rawTrades.map((t, i) => ({ ...t, number: i + 1, buyerAdmitted: welcome[i]! })),
    bids: bids.map((b, i) => ({ ...b, eligible: eligible[i]! })),
    isBuyer: bids.some((b) => b.buyer === me) || (offer.stage === STAGE.accepted && offer.buyer === me),
    isChecker: checker === me,
  };
}
export type Company = Awaited<ReturnType<typeof loadCompany>>;

export const findCompanies = (founder: Address) =>
  reader.readContract({ address: REGISTRY!, abi: registryAbi, functionName: 'companiesOf', args: [founder] });
export const isCompany = (address: Address) =>
  reader.readContract({ address: REGISTRY!, abi: registryAbi, functionName: 'isCompany', args: [address] });

/** The newest companies on Stub. The registry makes nothing but companies, so its counter gives every address. */
const NEWEST = 120;
export async function allCompanies(): Promise<Address[]> {
  const next = await bulk.getTransactionCount({ address: REGISTRY! });
  const first = Math.max(1, next - NEWEST);
  return Array.from({ length: Math.max(0, next - first) }, (_, i) => getContractAddress({ from: REGISTRY!, nonce: BigInt(next - 1 - i) }));
}

/** Companies this wallet owns or has held shares in, however it came by them. */
export async function myCompanies(me: Address) {
  const all = await allCompanies();
  const mine = await Promise.all(
    all.map(async (address) => {
      const [owner, balance] = await Promise.all([
        bulk.readContract({ address, abi: companyAbi, functionName: 'owner' }),
        bulk.readContract({ address, abi: companyAbi, functionName: 'confidentialBalanceOf', args: [me] }),
      ]);
      return { address, owns: owner === me, holds: balance !== zeroHash };
    }),
  );
  return mine.filter((c) => c.owns || c.holds);
}

/** Companies this wallet has opened from a link, kept in this browser so holders can find them again. */
// Filed under the registry too, so companies from an older version of Stub do not linger in the list.
const seenKey = (me: Address) => `stub:seen:${REGISTRY}:${me}`;
export const seenCompanies = (me: Address): Address[] => JSON.parse(localStorage.getItem(seenKey(me)) || '[]');
const remember = (me: Address, company: Address) => {
  const old = seenCompanies(me);
  if (!old.includes(company)) localStorage.setItem(seenKey(me), JSON.stringify([company, ...old].slice(0, 12)));
};

export async function companyCard(address: Address) {
  const get = (functionName: string) => reader.readContract({ address, abi: companyAbi, functionName } as never) as Promise<unknown>;
  const [name, symbol, holders] = await Promise.all([get('name'), get('symbol'), get('holders')]);
  return { address, name: name as string, symbol: symbol as string, holders: (holders as Address[]).length };
}

const fromUrl = () => {
  const value = new URLSearchParams(location.search).get('company');
  return value && isAddress(value) ? getAddress(value) : null;
};

export function useCompany(me: Session | null) {
  const [address, setAddress] = useState<Address | null>(fromUrl);
  const [company, setCompany] = useState<Company | null>(null);
  const [problem, setProblem] = useState('');
  const latest = useRef(0);

  const open = useCallback((next: Address | null) => {
    history.pushState(null, '', next ? `?company=${next}` : location.pathname);
    setCompany(null);
    setProblem('');
    setAddress(next);
  }, []);

  const refresh = useCallback(async () => {
    if (!me || !address) return;
    const run = ++latest.current;
    try {
      const next = (await isCompany(address)) ? await loadCompany(address, me.address) : null;
      if (run !== latest.current) return;
      setCompany(next);
      if (next) remember(me.address, address);
      setProblem(next ? '' : 'No Stub company lives at this address.');
    } catch {
      if (run === latest.current) setProblem('Could not reach BNB Chain. Trying again.');
    }
  }, [address, me]);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => document.hidden || void refresh(), LOCAL ? 3000 : 8000);
    return () => {
      clearInterval(timer);
      latest.current++;
    };
  }, [refresh]);
  useEffect(() => {
    const back = () => setAddress(fromUrl());
    addEventListener('popstate', back);
    return () => removeEventListener('popstate', back);
  }, []);
  return { address, company: me && company?.address === address ? company : null, problem, open, refresh };
}

/** Clear values live in memory only, filed under the wallet that opened them. No other wallet is shown them. */
export function useSecrets(me: Session | null) {
  const [all, setAll] = useState<Readonly<Record<Address, ReadonlyMap<Hex, bigint>>>>({});
  const [hidden, setHidden] = useState<ReadonlySet<Hex>>(new Set());
  const known = useRef(all);
  known.current = all;
  const read = useCallback(
    async (contractAddress: Address, handles: Hex[]) => {
      const asked = [...new Set(handles)].filter((h) => h !== zeroHash);
      if (!me || !asked.length) return new Map<Hex, bigint>();
      const show = () => setHidden((old) => new Set([...old].filter((h) => !asked.includes(h))));
      // A sealed number never changes, so one that was hidden opens again without a second decryption.
      const cached = new Map([...(known.current[me.address] ?? [])].filter(([h]) => asked.includes(h)));
      const wanted = asked.filter((h) => !cached.has(h));
      if (!wanted.length) {
        show();
        return cached;
      }
      await wakeLocalChain();
      const clear = await me.zama.decryption.decryptValues(wanted.map((encryptedValue) => ({ encryptedValue, contractAddress })));
      const found = new Map(Object.entries(clear).map(([h, v]) => [h as Hex, BigInt(v as bigint)]));
      setAll((old) => ({ ...old, [me.address]: new Map([...(old[me.address] ?? []), ...found]) }));
      show();
      return new Map([...cached, ...found]);
    },
    [me],
  );
  const mine = me && all[me.address];
  const values = useMemo(() => (mine ? new Map([...mine].filter(([h]) => !hidden.has(h))) : NOTHING), [mine, hidden]);
  const hide = (handles: Hex[]) => setHidden((old) => new Set([...old, ...handles]));
  return { values, read, hide, forget: () => (setAll({}), setHidden(new Set())) };
}

const NOTHING: ReadonlyMap<Hex, bigint> = new Map();

/** Names never leave this browser. */
const NAMES = 'stub:names';
export function useNames() {
  const [names, setNames] = useState<Record<string, string>>(() => JSON.parse(localStorage.getItem(NAMES) || '{}'));
  const rename = (address: Address, name: string) =>
    setNames((old) => {
      const next = { ...old, [address.toLowerCase()]: name.trim() };
      localStorage.setItem(NAMES, JSON.stringify(next));
      return next;
    });
  return { nameOf: (a: Address) => names[a.toLowerCase()] || '', rename };
}

export const short = (a: Address) => (a === zeroAddress ? 'Company total' : `${a.slice(0, 6)}…${a.slice(-4)}`);
/** Hundredths of a percent, so 12.5% is 1250. */
export const parsePercent = (text: string) => (/^\d{1,3}(\.\d{0,2})?$/.test(text) ? BigInt(Math.round(Number(text) * 100)) : null);
export const partOf = (whole: bigint, percent: bigint) => (whole * percent) / 10_000n;
export const count = (n: bigint) => n.toLocaleString('en-US');
export const money = (n: bigint) => {
  const cents = (n % 1_000_000n).toString().padStart(6, '0').replace(/0{1,4}$/, '');
  return `$${(n / 1_000_000n).toLocaleString('en-US')}.${cents}`;
};
export const day = (seconds: number) =>
  new Date(seconds * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
export const parseShares = (text: string) => (/^[\d,]+$/.test(text.trim()) ? BigInt(text.replace(/,/g, '')) : null);
export const parsePrice = (text: string) => {
  const m = /^\$?([\d,]*)(?:\.(\d{1,6}))?$/.exec(text.trim());
  if (!m || (!m[1] && !m[2])) return null;
  return BigInt((m[1] || '0').replace(/,/g, '')) * 1_000_000n + BigInt((m[2] || '').padEnd(6, '0'));
};
