// Runs a full auction on BSC testnet with real encryption and real zero-knowledge proofs. Test wallets only.
// node --env-file=../.env.testnet story.mjs [company to carry on with]
import { appendFileSync, readFileSync } from 'node:fs';
import { Group } from '@semaphore-protocol/group';
import { Identity } from '@semaphore-protocol/identity';
import { generateProof } from '@semaphore-protocol/proof';
import { ZamaSDK, memoryStorage } from '@zama-fhe/sdk';
import { bscTestnet as fhe } from '@zama-fhe/sdk/chains';
import { node } from '@zama-fhe/sdk/node';
import { createConfig } from '@zama-fhe/sdk/viem';
import { createPublicClient, createWalletClient, formatEther, http, parseAbi, parseEther, zeroAddress, zeroHash } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { bscTestnet as chain } from 'viem/chains';

const network = 'https://bsc-testnet-rpc.publicnode.com';
const { registry, eligibility } = JSON.parse(readFileSync(new URL('../docs/testnet.json', import.meta.url)));
const REGISTRY = registry.address;
const LIST = eligibility.address;
const DOLLAR = '0xbD875FBC6048461f703691793049Da082CeF9e78';
const load = (n) => JSON.parse(readFileSync(new URL(`../artifacts/contracts/${n}.sol/${n}.json`, import.meta.url))).abi;
const [companyAbi, registryAbi, listAbi] = [load('StubCompany'), load('StubRegistry'), load('StubEligibility')];
const token = parseAbi(['function confidentialBalanceOf(address) view returns (bytes32)', 'function setOperator(address,uint48)', 'function underlying() view returns (address)', 'function wrap(address,uint256)']);
const plain = parseAbi(['function mint(address,uint256)', 'function approve(address,uint256) returns (bool)']);
const transport = http(network, { retryCount: 5, retryDelay: 800 });
const reader = createPublicClient({ chain, transport, pollingInterval: 1000 });
const t0 = Date.now();
const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0)}s]`, ...a);

const person = (name) => {
  const id = name === 'founder' ? 'BSC_TESTNET_PRIVATE_KEY' : `BSC_TESTNET_${name.toUpperCase()}_KEY`;
  if (!process.env[id]) {
    process.env[id] = generatePrivateKey();
    appendFileSync(new URL('../.env.testnet', import.meta.url), `${id}=${process.env[id]}\n`);
  }
  const account = privateKeyToAccount(process.env[id]);
  const wallet = createWalletClient({ account, chain, transport });
  const zama = new ZamaSDK(createConfig({ chains: [{ ...fhe, network }], publicClient: reader, walletClient: wallet, storage: memoryStorage, relayers: { [fhe.id]: node() } }));
  return { name, account, wallet, zama, address: account.address };
};
const [founder, ada, ben, lawyer, ...buyers] = ['founder', 'ada', 'ben', 'lawyer', 'buyer', 'rival', 'third', 'fourth', 'fifth'].map(person);
// Dollars per share, in millionths. The fifth bids the most but only brings $1,000.
const BIDS = [100_000n, 150_000n, 120_000n, 110_000n, 160_000n];
const SHORT = 1_000_000_000n;
const WINNER = 2;

const done = async (label, hash) => {
  const r = await reader.waitForTransactionReceipt({ hash });
  if (r.status !== 'success') throw new Error(`${label} failed: ${hash}`);
  log(label, 'gas', String(r.gasUsed), hash);
  return r;
};
const send = async (p, address, abi, functionName, args) => {
  await reader.simulateContract({ address, abi, functionName, args, account: p.account });
  return done(`${p.name} ${functionName}`, await p.wallet.writeContract({ address, abi, functionName, args }));
};
const get = (functionName, args = []) => reader.readContract({ address: company, abi: companyAbi, functionName, args });
const seal = async (p, value) => {
  const e = await p.zama.encrypt({ values: [{ value, type: 'euint64' }], contractAddress: company, userAddress: p.address });
  return [e.encryptedValues[0], e.inputProof];
};
const patiently = async (label, work) => {
  for (let i = 0; ; i++) {
    try {
      return await work();
    } catch (e) {
      if (i === 8) throw e;
      log(label, 'not ready:', e.message.slice(0, 90));
      await new Promise((r) => setTimeout(r, 6000));
    }
  }
};
const read = (p, handle, contractAddress = company) =>
  patiently(`${p.name} read`, async () => BigInt((await p.zama.decryption.decryptValues([{ encryptedValue: handle, contractAddress }]))[handle]));
const expect = (label, got, want) => {
  if (got !== want) throw new Error(`${label}: got ${got}, wanted ${want}`);
  log('PASS', label, String(got));
};
const refused = async (label, work) => {
  let error;
  try {
    await work();
  } catch (e) {
    error = e;
  }
  if (!error) throw new Error(`${label}: was allowed`);
  log('PASS', label, '-', (error.shortMessage || error.message).split('\n').slice(0, 3).join(' ').slice(0, 160));
};

process.on('uncaughtException', (e) => { log('STOPPED', (e.shortMessage || e.message).slice(0, 500), e.cause?.shortMessage || String(e.cause ?? '').slice(0, 300)); process.exit(1); });
process.on('unhandledRejection', (e) => { throw e; });
const dollars = (p) => reader.readContract({ address: DOLLAR, abi: token, functionName: 'confidentialBalanceOf', args: [p.address] });
const dollarsOf = async (p) => { const h = await dollars(p); return h === zeroHash ? 0n : read(p, h, DOLLAR); };
const list = (functionName, args = []) => reader.readContract({ address: LIST, abi: listAbi, functionName, args });
const SHARES = 6_100_000n;

let company = process.argv[2];
for (const p of [ada, ben, lawyer, ...buyers])
  if ((await reader.getBalance({ address: p.address })) < parseEther('0.002'))
    await done(`fund ${p.name}`, await founder.wallet.sendTransaction({ to: p.address, value: parseEther('0.003') }));
if (!company) {
  await send(founder, REGISTRY, registryAbi, 'create', ['Suya Robotics', 'SUYA', 10_000_000n]);
  company = (await reader.readContract({ address: REGISTRY, abi: registryAbi, functionName: 'companiesOf', args: [founder.address] })).at(-1);
}
log('company', company);

for (const [p, shares] of [[ada, 5_200_000n], [ben, 900_000n]]) {
  if ((await get('holders')).includes(p.address)) continue;
  if (!(await get('admitted', [p.address]))) await send(founder, company, companyAbi, 'admit', [p.address, true]);
  await send(founder, company, companyAbi, 'issue', [p.address, ...(await seal(founder, shares))]);
}
const balance = (p) => get('confidentialBalanceOf', [p.address]);
const benShares = await balance(ben);

if (!(await get('proofs')).length) {
  for (const n of [100_000n, 1_000_000n]) await send(ben, company, companyAbi, 'proveAtLeast', [lawyer.address, ...(await seal(ben, n)), 'Loan application']);
  const [yes, no] = await get('proofs');
  expect('viewer reads yes for 100,000', await read(lawyer, yes.answer), 1n);
  expect('viewer reads no for 1,000,000', await read(lawyer, no.answer), 0n);
  await refused('viewer cannot read Ben’s shares', () => lawyer.zama.decryption.decryptValues([{ encryptedValue: benShares, contractAddress: company }]));
  await refused('founder cannot read the answer', () => founder.zama.decryption.decryptValues([{ encryptedValue: yes.answer, contractAddress: company }]));
}

if ((await get('currentOffer')).stage < 2) {
  if (!(await get('eligibleOnly'))) await send(founder, company, companyAbi, 'setEligibleOnly', [true]);
  for (const p of buyers)
    if (!(await get('bids')).some((b) => b.buyer === p.address)) await send(founder, company, companyAbi, 'inviteBuyer', [p.address, Math.floor(Date.now() / 1000) + 86400]);
  await Promise.all([[ada, 100_000n], [ben, 500_000n]].map(async ([p, price]) => {
    if ((await get('minimumOf', [p.address])) === zeroHash) await send(p, company, companyAbi, 'sealMinimum', await seal(p, price));
  }));
  const adaMinimum = await get('minimumOf', [ada.address]);
  await refused('founder cannot read Ada’s lowest price', () => founder.zama.decryption.decryptValues([{ encryptedValue: adaMinimum, contractAddress: company }]));

  // The same pass the website opens: a signature over this message.
  const message = `Open my Stub investor pass.\n\nOnly sign this on Stub. Anyone with this signature could use your pass.\n\nList: ${LIST}`;
  for (const p of buyers) {
    p.pass = new Identity(await p.account.signMessage({ message }));
    if (!(await list('codes')).includes(p.pass.commitment)) await send(lawyer, LIST, listAbi, 'addInvestor', [p.pass.commitment]);
  }
  const codes = [...(await list('codes'))];
  const unproven = await seal(buyers[0], 1n);
  if (!(await list('isEligible', [company, buyers[0].address])))
    await refused('a buyer who has not proven cannot bid', () => reader.simulateContract({ address: company, abi: companyAbi, functionName: 'makeOffer', args: unproven, account: buyers[0].account }));
  for (const p of buyers) {
    if (await list('isEligible', [company, p.address])) continue;
    const q = await generateProof(p.pass, new Group(codes), BigInt(p.address), BigInt(company), 10, { wasm: 'public/zk/semaphore-10.wasm', zkey: 'public/zk/semaphore-10.zkey' });
    await send(p, LIST, listAbi, 'prove', [company, { merkleTreeDepth: BigInt(q.merkleTreeDepth), merkleTreeRoot: BigInt(q.merkleTreeRoot), nullifier: BigInt(q.nullifier), message: BigInt(q.message), scope: BigInt(q.scope), points: q.points.map(BigInt) }]);
  }

  const usdc = await reader.readContract({ address: DOLLAR, abi: token, functionName: 'underlying' });
  const placed = async (p) => (await get('bids')).find((b) => b.buyer === p.address)?.placed;
  const prepare = async (p, i) => {
    if (await placed(p)) return;
    const want = i === 4 ? SHORT : BIDS[i] * SHARES;
    const have = await dollarsOf(p);
    if (have < want) {
      await send(p, usdc, plain, 'mint', [p.address, want - have]);
      await send(p, usdc, plain, 'approve', [DOLLAR, want - have]);
      await send(p, DOLLAR, token, 'wrap', [p.address, want - have]);
    }
    await send(p, DOLLAR, token, 'setOperator', [company, Math.floor(Date.now() / 1000) + 7200]);
    p.sealed = await seal(p, BIDS[i]);
  };
  await Promise.all(buyers.map(prepare));
  // One at a time, so the fifth bid also closes the bidding. That is the heaviest transaction.
  for (const p of buyers) if (!(await placed(p))) await send(p, company, companyAbi, 'makeOffer', p.sealed);
  const [first] = await get('bids');
  expect('first buyer reads their own bid', await read(buyers[0], first.price), BIDS[0]);
  for (const p of [founder, buyers[1]]) await refused(`${p.name} cannot read the first bid`, () => p.zama.decryption.decryptValues([{ encryptedValue: first.price, contractAddress: company }]));
}

let offer = await get('currentOffer');
if (offer.stage === 2) {
  if (offer.counted < 2) await send(ada, company, companyAbi, 'countHolders', []);
  offer = await get('currentOffer');
  expect('founder reads the best funded bid', await read(founder, offer.price), BIDS[WINNER - 1]);
  const { clearValues, decryptionProof } = await patiently('answer', () => founder.zama.decryption.decryptPublicValues([offer.result]));
  expect('the answer names the winner', Number(clearValues[offer.result]), WINNER);
  await refused('a losing bid cannot be accepted', () => reader.simulateContract({ address: company, abi: companyAbi, functionName: 'acceptOffer', args: [5, decryptionProof], account: founder.account }));
  const before = await Promise.all([ada, ben].map(dollarsOf));
  log('before payout', before.join(' '));
  await send(founder, company, companyAbi, 'acceptOffer', [WINNER, decryptionProof]);
  for (const p of [ada, ben]) await send(p, company, companyAbi, 'payHolder', [p.address]);
  expect('Ada was paid', (await dollarsOf(ada)) - before[0], 5_200_000n * BIDS[WINNER - 1]);
  expect('Ben was paid', (await dollarsOf(ben)) - before[1], 900_000n * BIDS[WINNER - 1]);
  for (const [i, p] of buyers.entries()) if (i + 1 !== WINNER) expect(`${p.name} has their money back`, (await dollarsOf(p)) >= (i === 4 ? SHORT : BIDS[i] * SHARES), true);
}
expect('winner owns every share', await read(buyers[WINNER - 1], await balance(buyers[WINNER - 1])), SHARES);
expect('winner owns the company', await get('owner'), buyers[WINNER - 1].address);
log('founder has', formatEther(await reader.getBalance({ address: founder.address })), 'tBNB left. ALL PASSED');
process.exit(0);
