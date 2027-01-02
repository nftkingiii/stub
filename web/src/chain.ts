import { ZamaSDK, cleartext, indexedDBStorage, memoryStorage } from '@zama-fhe/sdk';
import { bscTestnet as zamaBsc, hardhat as zamaLocal, type FheChain } from '@zama-fhe/sdk/chains';
import { createConfig } from '@zama-fhe/sdk/viem';
import { web } from '@zama-fhe/sdk/web';
import {
  BaseError,
  ContractFunctionRevertedError,
  UserRejectedRequestError,
  createPublicClient,
  createWalletClient,
  custom,
  getAddress,
  http,
  parseAbi,
  type Abi,
  type Account,
  type Address,
  type Hex,
  type WalletClient,
} from 'viem';
import { mnemonicToAccount } from 'viem/accounts';
import { bscTestnet, hardhat } from 'viem/chains';

export const LOCAL = import.meta.env.VITE_CHAIN === 'local';
export const REGISTRY = import.meta.env.VITE_REGISTRY as Address | undefined;
export const DOLLAR = import.meta.env.VITE_DOLLAR as Address | undefined;
/** Private share sales. A build without this address hides the page. */
export const TRADE = import.meta.env.VITE_TRADE as Address | undefined;
/** Listings anyone can offer on. A build without this address hides the page. */
export const MARKET = import.meta.env.VITE_MARKET as Address | undefined;
export const EXPLORER = LOCAL ? undefined : 'https://testnet.bscscan.com';

export const chain = LOCAL ? hardhat : bscTestnet;
const rpc = LOCAL ? 'http://127.0.0.1:8545' : import.meta.env.VITE_RPC_URL || 'https://bsc-testnet-rpc.publicnode.com';
export const reader = createPublicClient({ chain, transport: http(rpc), pollingInterval: LOCAL ? 300 : 1500 });

/** For lists that read many contracts at once. */
export const bulk = createPublicClient({ chain, transport: http(rpc, { batch: { batchSize: 40, wait: 10 } }) });

export const tokenAbi = parseAbi([
  'function confidentialBalanceOf(address) view returns (bytes32)',
  'function isOperator(address,address) view returns (bool)',
  'function setOperator(address,uint48)',
  'function underlying() view returns (address)',
  'function wrap(address,uint256)',
  'function mint(address,uint64)',
]);
const plainDollarAbi = parseAbi(['function mint(address,uint256)', 'function approve(address,uint256) returns (bool)']);
export const aclAbi = parseAbi(['function persistAllowed(bytes32,address) view returns (bool)']);
export const ACL: Address = (LOCAL ? zamaLocal : zamaBsc).aclContractAddress;

export type Session = { address: Address; label?: string; wallet: WalletClient; account: Account | Address; zama: ZamaSDK };

export const PEOPLE = ['Founder', 'Ada', 'Ben', 'Buyer', 'Lawyer', 'Rival'] as const;
/** Addresses of the test wallets above, for their seals. */
export const PEOPLE_AT = [
  '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266',
  '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
  '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC',
  '0x90F79bf6EB2c4f870365E785982E1f101E93b906',
  '0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65',
  '0x9965507D1a55bcC2695C58ba16FB37d819B0A4dc',
] as const;

const domainAbi = parseAbi([
  'function eip712Domain() view returns (bytes1,string,string,uint256,address,bytes32,uint256[])',
]);
// The local chain signs with its own gateway settings, so read them instead of assuming the preset.
async function zamaChain(): Promise<FheChain> {
  if (!LOCAL) return { ...zamaBsc, network: rpc };
  const domain = (address: Address) =>
    reader.readContract({ address, abi: domainAbi, functionName: 'eip712Domain' });
  const [input, kms] = await Promise.all([
    domain(zamaLocal.inputVerifierContractAddress),
    domain(zamaLocal.kmsContractAddress),
  ]);
  return {
    ...zamaLocal,
    gatewayChainId: Number(input[3]),
    verifyingContractAddressInputVerification: input[4],
    verifyingContractAddressDecryption: kms[4],
  };
}

async function session(wallet: WalletClient, account: Account | Address, label?: string): Promise<Session> {
  const fhe = await zamaChain();
  const zama = new ZamaSDK(
    createConfig({
      chains: [fhe],
      publicClient: reader,
      walletClient: wallet as never,
      storage: LOCAL ? memoryStorage : indexedDBStorage,
      relayers: { [fhe.id]: LOCAL ? cleartext() : web() } as never,
    }),
  );
  return { address: typeof account === 'string' ? account : account.address, account, wallet, zama, label };
}

/** Local chain only: well-known development keys that hold no real money. */
export function localSession(index: number) {
  const account = mnemonicToAccount('test test test test test test test test test test test junk', { addressIndex: index });
  return session(createWalletClient({ account, chain, transport: http(rpc) }), account, PEOPLE[index]);
}

/** An idle local chain keeps the time of its last block and rejects a permission signed after it. Move it ahead first. */
export async function wakeLocalChain() {
  const now = Math.floor(Date.now() / 1000);
  if (!LOCAL || Number((await reader.getBlock()).timestamp) > now + 5) return;
  const ask = reader.request as (call: { method: string; params: unknown[] }) => Promise<unknown>;
  await ask({ method: 'evm_setNextBlockTimestamp', params: [now + 30] });
  await ask({ method: 'evm_mine', params: [] });
}

type Injected = { request(args: { method: string; params?: unknown[] }): Promise<unknown>; on?(e: string, f: () => void): void };
export type BrowserWallet = { id: string; name: string; icon?: string; provider: Injected };

// Browsers with several wallets fight over window.ethereum, so ask each one to announce itself (EIP-6963).
const announced = new Map<string, BrowserWallet>();
export function onWallet(found: (wallet: BrowserWallet) => void) {
  const hear = (e: Event) => {
    const { info, provider } = (e as CustomEvent<{ info: { rdns: string; name: string; icon: string }; provider: Injected }>).detail;
    if (announced.has(info.rdns)) return;
    const wallet = { id: info.rdns, name: info.name, icon: info.icon, provider };
    announced.set(info.rdns, wallet);
    found(wallet);
  };
  announced.clear();
  addEventListener('eip6963:announceProvider', hear);
  dispatchEvent(new Event('eip6963:requestProvider'));
  return () => removeEventListener('eip6963:announceProvider', hear);
}
export function browserWallets(): BrowserWallet[] {
  if (announced.size) return [...announced.values()];
  const provider = (window as unknown as { ethereum?: Injected }).ethereum;
  return provider ? [{ id: 'injected', name: 'Browser wallet', provider }] : [];
}

/** The wallet to reopen on the next visit. Disconnecting forgets it. */
const LAST = 'stub:wallet';
export const lastWallet = {
  get: () => browserWallets().find((w) => w.id === localStorage.getItem(LAST)),
  set: (id: string) => localStorage.setItem(LAST, id),
  forget: () => localStorage.removeItem(LAST),
};

export async function browserSession(ethereum: Injected, ask: boolean): Promise<Session | null> {
  const [first] = (await ethereum.request({ method: ask ? 'eth_requestAccounts' : 'eth_accounts' })) as Address[];
  if (!first) return null;
  const account = getAddress(first);
  const wallet = createWalletClient({ account, chain, transport: custom(ethereum as never) });
  if ((await wallet.getChainId()) !== chain.id) {
    if (!ask) return null;
    await wallet.switchChain({ id: chain.id }).catch(async (error) => {
      if (error instanceof UserRejectedRequestError) throw error;
      await wallet.addChain({ chain });
      await wallet.switchChain({ id: chain.id });
    });
  }
  return session(wallet, account);
}

export async function send(s: Session, address: Address, abi: Abi | readonly unknown[], functionName: string, args: unknown[]) {
  const call = { address, abi: abi as Abi, functionName, args, account: s.account };
  await reader.simulateContract(call);
  const hash = await s.wallet.writeContract({ ...call, chain });
  const receipt = await reader.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success') throw new Error('The transaction failed on chain.');
  return receipt;
}

export async function seal(s: Session, contractAddress: Address, ...values: bigint[]): Promise<Hex[]> {
  const { encryptedValues, inputProof } = await s.zama.encrypt({
    values: values.map((value) => ({ value, type: 'euint64' as const })),
    contractAddress,
    userAddress: s.address,
  });
  return [...(encryptedValues as Hex[]), inputProof as Hex];
}

/** Zama's mock USDC refuses to mint more than this at once. Measured on BSC testnet, 24 Dec 2026. */
const MINT_LIMIT = 1_000_000_000_000n;
export const mintsFor = (amount: bigint) => (LOCAL ? 1 : Number((amount + MINT_LIMIT - 1n) / MINT_LIMIT));

/** Test dollars. Local chain mints directly. BSC testnet mints Zama's mock USDC and wraps it. */
export async function getDollars(s: Session, amount: bigint, onStep: (text: string) => void) {
  const dollar = DOLLAR!;
  if (LOCAL) return send(s, dollar, tokenAbi, 'mint', [s.address, amount]);
  const plain = await reader.readContract({ address: dollar, abi: tokenAbi, functionName: 'underlying' });
  const mints = mintsFor(amount);
  for (let i = 0; i < mints; i++) {
    onStep(`Minting test USDC, ${i + 1} of ${mints + 2}`);
    const left = amount - MINT_LIMIT * BigInt(i);
    await send(s, plain, plainDollarAbi, 'mint', [s.address, left < MINT_LIMIT ? left : MINT_LIMIT]);
  }
  onStep(`Allowing the wrapper, ${mints + 1} of ${mints + 2}`);
  await send(s, plain, plainDollarAbi, 'approve', [dollar, amount]);
  onStep(`Sealing the balance, ${mints + 2} of ${mints + 2}`);
  return send(s, dollar, tokenAbi, 'wrap', [s.address, amount]);
}

const MESSAGES: Record<string, string> = {
  NotOwner: 'Only the company owner can do this.',
  NotBuyer: 'Only an invited buyer can do this.',
  NotEligible: 'Prove you are a checked investor first.',
  AlreadyInvited: 'That wallet is already a buyer in this sale.',
  TooManyBuyers: 'A sale takes up to five buyers.',
  NotChecker: 'Only the checker can add investors.',
  AlreadyUsed: 'Your pass has already cleared another wallet for this company.',
  InvalidProof: 'The proof did not check out. Try again.',
  NotAdmitted: 'The company has not admitted that wallet, so no shares moved.',
  InvalidAddress: 'That wallet address cannot be used here.',
  InvalidPurpose: 'Give a reason of up to 140 characters.',
  InvalidDeadline: 'Pick a deadline within the next 30 days.',
  NothingToView: 'That wallet has never held shares.',
  NotYourRecord: 'You can only open your own record.',
  SharesFrozen: 'Shares are frozen while an offer is open.',
  AlreadyHolder: 'The buyer cannot be the owner or an existing holder.',
  NotHolder: 'That wallet holds no shares here.',
  AlreadyPaid: 'This holder has been paid.',
  OfferExpired: 'The offer has passed its deadline.',
  OfferStillOpen: 'You can take the offer back after its deadline.',
  StillCounting: 'Ask the holders first.',
  HoldersDeclined: 'The holders did not agree to this price.',
  WrongStage: 'The sale has moved on. The page will catch up in a moment.',
  NotSeller: 'Only the seller can take this back.',
  TradeClosed: 'This offer has already been answered or taken back.',
  ERC7984UnauthorizedSpender: 'The seller has not let Stub move these shares, or that permission ran out.',
  AlreadyOffered: 'You already have an offer on this. Take it back to send another.',
  TooManyOffers: 'This listing has its limit of 20 waiting offers.',
  ListingClosed: 'This listing has been sold or taken down.',
  ListingExpired: 'This listing has ended.',
  OfferClosed: 'This offer has already been accepted or returned.',
  InvalidShares: 'That is more shares than this company can have.',
  TooManyHolders: 'This company has reached 200 holders.',
};

export function explain(error: unknown): string {
  const code = (error as { code?: number } | null)?.code;
  if (code === 4001) return 'You declined it in your wallet.';
  if (code === -32002) return 'Your wallet is already asking. Open it to answer.';
  if (error instanceof BaseError) {
    if (error.walk((e) => e instanceof UserRejectedRequestError)) return 'You declined it in your wallet.';
    const reverted = error.walk((e) => e instanceof ContractFunctionRevertedError);
    if (reverted instanceof ContractFunctionRevertedError) {
      const name = reverted.data?.errorName;
      return (name && MESSAGES[name]) || `The contract refused this${name ? ` (${name})` : ''}.`;
    }
    if (/insufficient funds/i.test(error.message)) return 'This wallet needs test BNB to pay for gas.';
    return error.shortMessage;
  }
  const { message, cause } = (error ?? {}) as Error;
  if (cause instanceof BaseError) return explain(cause);
  return message || 'Something went wrong. Try again.';
}
