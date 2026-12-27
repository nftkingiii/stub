import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { network } from 'hardhat';
import { zeroAddress, type Address, type Hex } from 'viem';

const connection = await network.create();
const { fhevm, viem, networkHelpers } = connection;
const [founder, ada, ben, stranger] = await viem.getWalletClients();
type Wallet = typeof founder;
const DOLLAR = 1_000_000n;

const seal = async (value: bigint, contractAddress: Address, wallet: Wallet) => {
  const s = await fhevm.helpers.encryptUint64({ value, contractAddress, userAddress: wallet.account.address });
  return [s.externalEuint64, s.inputProof] as const;
};
const now = async () => BigInt(await networkHelpers.time.latest());
const soon = async () => Number((await now()) + 86_400n);
const clear = (handle: Hex) => (BigInt(handle) === 0n ? 0n : fhevm.cleartextDb.readUint64({ euint64: handle }));

async function setup() {
  const dollar = await viem.deployContract('TestDollar');
  const registry = await viem.deployContract('StubRegistry', [dollar.address, (await viem.deployContract('TestEligibility')).address]);
  await registry.write.create(['Kolanut Labs', 'KOLA', 10_000_000n]);
  const [address] = await registry.read.companiesOf([founder.account.address]);
  const company = await viem.getContractAt('StubCompany', address);
  const trade = await viem.deployContract('StubTrade', [dollar.address, registry.address]);
  for (const [who, n] of [[founder, 9_000_000n], [ada, 1_000_000n]] as const) {
    await company.write.admit([who.account.address, true]);
    await company.write.issue([who.account.address, ...(await seal(n, company.address, founder))]);
  }
  await company.write.admit([ben.account.address, true]);
  return { dollar, registry, company, trade };
}
type Base = Awaited<ReturnType<typeof setup>>;

async function open({ company, trade }: Base, shares: bigint, least: bigint, { seller = ada, buyer = ben.account.address as Address, deadline = 0, operator = true } = {}) {
  const { encryptedValues, inputProof } = await fhevm.client.encryptValues({
    values: [{ type: 'uint64', value: shares }, { type: 'uint64', value: least }],
    contractAddress: trade.address,
    userAddress: seller.account.address,
  });
  if (operator) await company.write.setOperator([trade.address, await soon()], { account: seller.account });
  return trade.write.open([company.address, buyer, deadline || (await soon()), encryptedValues[0] as Hex, encryptedValues[1] as Hex, inputProof], { account: seller.account });
}
async function answer({ dollar, company, trade }: Base, price: bigint, money: bigint, { who = ben, number = 1n } = {}) {
  if (money) await dollar.write.mint([who.account.address, money]);
  await dollar.write.setOperator([trade.address, await soon()], { account: who.account });
  return trade.write.answer([company.address, number, ...(await seal(price, trade.address, who))], { account: who.account });
}
const shares = async (b: Base, who: Wallet) => clear(await b.company.read.confidentialBalanceOf([who.account.address]));
const money = async (b: Base, who: Address) => clear(await b.dollar.read.confidentialBalanceOf([who]));
const last = async (b: Base) => (await b.trade.read.tradesOf([b.company.address])).at(-1)!;
const fails = (p: Promise<unknown>, c: unknown, name: string) => viem.assertions.revertWithCustomError(p as Promise<Hex>, c as never, name as never);

/** Shares and money are where they started, and nothing is stuck in the contract. */
async function nothingMoved(b: Base, bens: bigint) {
  assert.equal(await shares(b, ada), 1_000_000n);
  assert.equal(await shares(b, ben), 0n);
  assert.equal(await money(b, ada.account.address), 0n);
  assert.equal(await money(b, ben.account.address), bens);
  assert.equal(await money(b, b.trade.address), 0n);
  const t = await last(b);
  assert.equal(await fhevm.cleartextDb.readBool({ ebool: t.done }), false);
  assert.equal(await clear(t.paid), 0n);
}

void describe('selling some shares privately', () => {
  void it('swaps shares for the price the buyer named, and leaves the company alone', async () => {
    const b = await setup();
    await open(b, 400_000n, DOLLAR / 5n);
    await answer(b, DOLLAR / 4n, 150_000n * DOLLAR);
    assert.equal(await shares(b, ada), 600_000n);
    assert.equal(await shares(b, ben), 400_000n);
    assert.equal(await shares(b, founder), 9_000_000n);
    assert.equal(await money(b, ada.account.address), 100_000n * DOLLAR);
    assert.equal(await money(b, ben.account.address), 50_000n * DOLLAR);
    assert.equal(await money(b, b.trade.address), 0n);
    assert.equal((await b.company.read.owner()).toLowerCase(), founder.account.address);
    assert.equal(await b.company.read.saleId(), 0n);
  });

  void it('agrees at exactly the least price', async () => {
    const b = await setup();
    await open(b, 1_000_000n, 200_000n);
    await answer(b, 200_000n, 200_000n * DOLLAR);
    assert.equal(await shares(b, ben), 1_000_000n);
    assert.equal(await shares(b, ada), 0n);
  });

  void it('moves nothing when the price is one unit too low', async () => {
    const b = await setup();
    await open(b, 400_000n, 200_000n);
    await answer(b, 199_999n, 100_000n * DOLLAR);
    await nothingMoved(b, 100_000n * DOLLAR);
  });

  void it('moves nothing when the buyer is short of money', async () => {
    const b = await setup();
    await open(b, 400_000n, 200_000n);
    await answer(b, 250_000n, 100_000n * DOLLAR - 1n);
    await nothingMoved(b, 100_000n * DOLLAR - 1n);
  });

  void it('gives the money back when the seller does not have the shares', async () => {
    const b = await setup();
    await open(b, 1_000_001n, 200_000n);
    await answer(b, 250_000n, 300_000n * DOLLAR);
    await nothingMoved(b, 300_000n * DOLLAR);
  });

  void it('is safe with zero shares, too many shares, a zero price and a huge price', async () => {
    for (const [n, least, price] of [[0n, 0n, 250_000n], [2n ** 63n, 0n, 4n], [400_000n, 0n, 0n], [400_000n, 0n, 2n ** 64n - 1n]] as const) {
      const b = await setup();
      await open(b, n, least);
      await answer(b, price, 100_000n * DOLLAR);
      await nothingMoved(b, 100_000n * DOLLAR);
    }
  });

  void it('sells the same shares only once across two offers', async () => {
    const b = await setup();
    await open(b, 700_000n, 1n);
    await open(b, 700_000n, 1n);
    await answer(b, 100_000n, 200_000n * DOLLAR);
    await answer(b, 100_000n, 0n, { number: 2n });
    assert.equal(await shares(b, ben), 700_000n);
    assert.equal(await money(b, ben.account.address), 130_000n * DOLLAR);
    assert.equal(await money(b, b.trade.address), 0n);
  });
});

void describe('who can read a private sale', () => {
  void it('keeps the least price from the buyer and a refused price from the seller', async () => {
    const b = await setup();
    await open(b, 400_000n, 200_000n);
    await answer(b, 150_000n, 100_000n * DOLLAR);
    const t = await last(b);
    const read = (euint64: Hex, who: Wallet) => fhevm.helpers.decryptUint64({ euint64, contractAddress: b.trade.address, userAddress: who.account.address });
    assert.equal(await read(t.shares, ben), 400_000n);
    assert.equal(await read(t.least, ada), 200_000n);
    assert.equal(await read(t.price, ben), 150_000n);
    assert.equal(await read(t.paid, ada), 0n);
    await assert.rejects(read(t.least, ben));
    await assert.rejects(read(t.price, ada));
    for (const who of [founder, stranger]) for (const h of [t.shares, t.least, t.price, t.paid]) await assert.rejects(read(h, who));
    for (const who of [ada, ben]) assert.equal(await fhevm.helpers.decryptBool({ ebool: t.done, contractAddress: b.trade.address, userAddress: who.account.address }), false);
    await assert.rejects(fhevm.helpers.decryptBool({ ebool: t.done, contractAddress: b.trade.address, userAddress: founder.account.address }));
  });

  void it('looks the same from outside whether it was a yes or a no', async () => {
    const seen = [];
    for (const price of [150_000n, 250_000n]) {
      const b = await setup();
      await open(b, 400_000n, 200_000n);
      const hash = await answer(b, price, 100_000n * DOLLAR);
      const receipt = await (await viem.getPublicClient()).getTransactionReceipt({ hash });
      const holders = await b.company.read.holders();
      seen.push([receipt.logs.length, receipt.logs.map((l) => l.topics[0]).join(), holders.length, (await last(b)).state].join('|'));
    }
    assert.equal(seen[0], seen[1]);
  });
});

void describe('rules of a private sale', () => {
  void it('takes one answer, only from the buyer, only in time', async () => {
    const b = await setup();
    const deadline = await soon();
    await open(b, 400_000n, 200_000n, { deadline });
    await fails(answer(b, 250_000n, 1n, { who: stranger }), b.trade, 'NotBuyer');
    await fails(answer(b, 250_000n, 1n, { number: 2n }), b.trade, 'TradeClosed');
    await fails(answer(b, 250_000n, 1n, { number: 0n }), b.trade, 'TradeClosed');
    await answer(b, 100_000n, 1n);
    await fails(answer(b, 250_000n, 1n), b.trade, 'TradeClosed');
    await open(b, 400_000n, 200_000n, { deadline: await soon() });
    await networkHelpers.time.increase(90_000);
    await fails(answer(b, 250_000n, 1n, { number: 2n }), b.trade, 'OfferExpired');
  });

  void it('lets only the seller take it back, and only before the answer', async () => {
    const b = await setup();
    await open(b, 400_000n, 200_000n);
    await fails(b.trade.write.cancel([b.company.address, 1n], { account: ben.account }), b.trade, 'NotSeller');
    await b.trade.write.cancel([b.company.address, 1n], { account: ada.account });
    await fails(answer(b, 250_000n, 1n), b.trade, 'TradeClosed');
    await fails(b.trade.write.cancel([b.company.address, 1n], { account: ada.account }), b.trade, 'TradeClosed');
  });

  void it('refuses strangers, fake companies, bad buyers and bad dates', async () => {
    const b = await setup();
    await fails(open(b, 1n, 1n, { seller: ben }), b.trade, 'NotHolder');
    for (const buyer of [zeroAddress, ada.account.address, b.company.address, b.trade.address]) await fails(open(b, 1n, 1n, { buyer }), b.trade, 'InvalidAddress');
    await fails(open(b, 1n, 1n, { deadline: 1 }), b.trade, 'InvalidDeadline');
    await fails(open(b, 1n, 1n, { deadline: (await soon()) + 31 * 86_400 }), b.trade, 'InvalidDeadline');
    const s = await seal(1n, b.trade.address, ada);
    await fails(b.trade.write.open([b.dollar.address, ben.account.address, await soon(), s[0], s[0], s[1]], { account: ada.account }), b.trade, 'NotACompany');
  });

  void it('needs the company to admit the buyer, and can then go ahead', async () => {
    const b = await setup();
    await b.company.write.admit([ben.account.address, false]);
    await open(b, 400_000n, 200_000n);
    await fails(answer(b, 250_000n, 100_000n * DOLLAR), b.company, 'NotAdmitted');
    assert.equal((await last(b)).state, 0);
    await b.company.write.admit([ben.account.address, true]);
    await answer(b, 250_000n, 0n);
    assert.equal(await shares(b, ben), 400_000n);
  });

  void it('cannot move shares the seller never put under its control', async () => {
    const b = await setup();
    await open(b, 400_000n, 200_000n, { operator: false });
    await fails(answer(b, 250_000n, 100_000n * DOLLAR), b.company, 'ERC7984UnauthorizedSpender');
    assert.equal(await money(b, ben.account.address), 100_000n * DOLLAR);
  });

  void it('waits while the whole company is under offer', async () => {
    const b = await setup();
    await open(b, 400_000n, 200_000n);
    await b.company.write.inviteBuyer([stranger.account.address, await soon()]);
    await b.dollar.write.setOperator([b.company.address, await soon()], { account: stranger.account });
    await b.company.write.makeOffer([...(await seal(1n, b.company.address, stranger))], { account: stranger.account });
    await fails(answer(b, 250_000n, 100_000n * DOLLAR), b.company, 'SharesFrozen');
  });

  void it('stays inside Zama’s compute limit', async () => {
    const b = await setup();
    await open(b, 400_000n, 200_000n);
    // A buyer who already has balances costs the most.
    await answer(b, 250_000n, 300_000n * DOLLAR);
    await open(b, 400_000n, 200_000n);
    const { globalHCU, maxHCUDepth } = await fhevm.computeTransactionHCU(await answer(b, 250_000n, 0n, { number: 2n }));
    console.log({ globalHCU, maxHCUDepth });
    assert.ok(globalHCU < 20_000_000 && maxHCUDepth < 5_000_000);
  });
});
