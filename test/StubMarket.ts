import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { network } from 'hardhat';
import type { Address, Hex } from 'viem';

const connection = await network.create();
const { fhevm, viem, networkHelpers } = connection;
const [founder, ada, ben, cara, stranger] = await viem.getWalletClients();
type Wallet = typeof founder;
const DOLLAR = 1_000_000n;

const seal = async (value: bigint, contractAddress: Address, wallet: Wallet) => {
  const s = await fhevm.helpers.encryptUint64({ value, contractAddress, userAddress: wallet.account.address });
  return [s.externalEuint64, s.inputProof] as const;
};
const soon = async (days = 1) => Number(BigInt(await networkHelpers.time.latest()) + 86_400n * BigInt(days));
const clear = (handle: Hex) => (BigInt(handle) === 0n ? 0n : fhevm.cleartextDb.readUint64({ euint64: handle }));

async function setup() {
  const dollar = await viem.deployContract('TestDollar');
  const registry = await viem.deployContract('StubRegistry', [dollar.address, (await viem.deployContract('TestEligibility')).address]);
  await registry.write.create(['Kolanut Labs', 'KOLA', 10_000_000n]);
  const [address] = await registry.read.companiesOf([founder.account.address]);
  const company = await viem.getContractAt('StubCompany', address);
  const market = await viem.deployContract('StubMarket', [dollar.address, registry.address]);
  await company.write.admit([ada.account.address, true]);
  await company.write.issue([ada.account.address, ...(await seal(1_000_000n, company.address, founder))]);
  await company.write.admit([ben.account.address, true]);
  return { dollar, registry, company, market };
}
type Base = Awaited<ReturnType<typeof setup>>;
async function list({ company, market }: Base, n = 400_000n, least = DOLLAR / 5n, { seller = ada, operator = true, deadline = 0 } = {}) {
  if (operator) await company.write.setOperator([market.address, await soon(31)], { account: seller.account });
  return market.write.list([company.address, n, deadline || (await soon()), ...(await seal(least, market.address, seller))], { account: seller.account });
}
async function offer({ dollar, market }: Base, who: Wallet, price: bigint, money: bigint, id = 0n) {
  if (money) await dollar.write.mint([who.account.address, money]);
  await dollar.write.setOperator([market.address, await soon()], { account: who.account });
  return market.write.offer([id, ...(await seal(price, market.address, who))], { account: who.account });
}
const shares = async (b: Base, who: Wallet) => clear(await b.company.read.confidentialBalanceOf([who.account.address]));
const money = async (b: Base, who: Address) => clear(await b.dollar.read.confidentialBalanceOf([who]));
const offers = async (b: Base, id = 0) => (await b.market.read.page([0n, 50n]))[1][id]!;
const listing = async (b: Base, id = 0) => (await b.market.read.page([0n, 50n]))[0][id]!;
const fails = (p: Promise<unknown>, c: unknown, name: string) => viem.assertions.revertWithCustomError(p as Promise<Hex>, c as never, name as never);

void describe('the share market', () => {
  void it('sells to the chosen buyer and lets the others take their money back', async () => {
    const b = await setup();
    await b.company.write.admit([cara.account.address, true]);
    await list(b);
    await offer(b, ben, DOLLAR / 4n, 150_000n * DOLLAR);
    await offer(b, cara, (DOLLAR * 3n) / 10n, 120_000n * DOLLAR);
    assert.equal(await money(b, b.market.address), 220_000n * DOLLAR);
    await b.market.write.accept([0n, 1n], { account: ada.account });
    assert.equal(await shares(b, ada), 600_000n);
    assert.equal(await shares(b, cara), 400_000n);
    assert.equal(await money(b, ada.account.address), 120_000n * DOLLAR);
    await b.market.write.takeBack([0n, 0n], { account: ben.account });
    assert.equal(await money(b, ben.account.address), 150_000n * DOLLAR);
    assert.equal(await shares(b, ben), 0n);
    assert.equal(await money(b, b.market.address), 0n);
    assert.equal((await listing(b)).state, 1);
  });

  void it('shows the seller a good price, and a zero for one below the least', async () => {
    const b = await setup();
    await list(b);
    await offer(b, ben, DOLLAR / 5n - 1n, 100_000n * DOLLAR);
    await offer(b, cara, DOLLAR / 5n, 100_000n * DOLLAR);
    const [low, good] = await offers(b);
    assert.equal(await clear(low!.shown), 0n);
    assert.equal(await clear(good!.shown), DOLLAR / 5n);
    assert.equal(await clear(low!.price), DOLLAR / 5n - 1n);
  });

  void it('shows zero for an offer that is not paid for, and holds nothing', async () => {
    const b = await setup();
    await list(b);
    await offer(b, ben, DOLLAR, 399_999n * DOLLAR);
    const [o] = await offers(b);
    assert.equal(await clear(o!.shown), 0n);
    assert.equal(await clear(o!.held), 0n);
    assert.equal(await money(b, ben.account.address), 399_999n * DOLLAR);
  });

  void it('moves nothing when the seller accepts an offer shown as zero', async () => {
    const b = await setup();
    await list(b);
    await offer(b, ben, DOLLAR / 10n, 50_000n * DOLLAR);
    await b.market.write.accept([0n, 0n], { account: ada.account });
    assert.equal(await shares(b, ada), 1_000_000n);
    assert.equal(await shares(b, ben), 0n);
    assert.equal(await money(b, ada.account.address), 0n);
    assert.equal(await money(b, ben.account.address), 50_000n * DOLLAR);
    assert.equal(await money(b, b.market.address), 0n);
  });

  void it('returns the money when the seller listed more than they hold', async () => {
    const b = await setup();
    await list(b, 1_000_001n);
    await offer(b, ben, DOLLAR, 2_000_000n * DOLLAR);
    await b.market.write.accept([0n, 0n], { account: ada.account });
    const [o] = await offers(b);
    assert.equal(await clear(o!.moved), 0n);
    assert.equal(await clear(o!.paid), 0n);
    assert.equal(await shares(b, ada), 1_000_000n);
    assert.equal(await money(b, ben.account.address), 2_000_000n * DOLLAR);
    assert.equal(await money(b, b.market.address), 0n);
  });

  void it('needs the company to admit the buyer, and can be accepted after that', async () => {
    const b = await setup();
    await list(b);
    await offer(b, cara, DOLLAR, 400_000n * DOLLAR);
    await fails(b.market.write.accept([0n, 0n], { account: ada.account }), b.company, 'NotAdmitted');
    assert.equal((await listing(b)).state, 0);
    await b.company.write.admit([cara.account.address, true]);
    await b.market.write.accept([0n, 0n], { account: ada.account });
    assert.equal(await shares(b, cara), 400_000n);
  });

  void it('lets a buyer replace an offer, and a seller decline one', async () => {
    const b = await setup();
    await list(b);
    await offer(b, ben, DOLLAR / 4n, 200_000n * DOLLAR);
    await fails(offer(b, ben, DOLLAR / 2n, 0n), b.market, 'AlreadyOffered');
    await b.market.write.takeBack([0n, 0n], { account: ben.account });
    await offer(b, ben, DOLLAR / 2n, 0n);
    await b.market.write.takeBack([0n, 1n], { account: ada.account });
    assert.equal(await money(b, ben.account.address), 200_000n * DOLLAR);
    await fails(b.market.write.takeBack([0n, 1n], { account: ben.account }), b.market, 'OfferClosed');
    await fails(b.market.write.accept([0n, 1n], { account: ada.account }), b.market, 'OfferClosed');
  });

  void it('returns money after the listing is cancelled or runs out', async () => {
    const b = await setup();
    await list(b);
    await list(b, 100n, 1n, { operator: false });
    await offer(b, ben, DOLLAR / 4n, 100_000n * DOLLAR, 0n);
    await offer(b, ben, DOLLAR, 100n * DOLLAR, 1n);
    await b.market.write.cancel([0n], { account: ada.account });
    await networkHelpers.time.increase(2 * 86_400);
    await fails(b.market.write.accept([1n, 0n], { account: ada.account }), b.market, 'ListingExpired');
    await fails(b.market.write.accept([0n, 0n], { account: ada.account }), b.market, 'ListingClosed');
    await b.market.write.takeBack([0n, 0n], { account: ben.account });
    await b.market.write.takeBack([1n, 0n], { account: ben.account });
    assert.equal(await money(b, ben.account.address), 100_100n * DOLLAR);
    assert.equal(await money(b, b.market.address), 0n);
  });

  void it('refuses the wrong people and wrong numbers', async () => {
    const b = await setup();
    await fails(list(b, 1n, 1n, { seller: stranger, operator: false }), b.market, 'NotHolder');
    await fails(list(b, 0n, 1n), b.market, 'InvalidShares');
    await fails(list(b, 10_000_001n, 1n), b.market, 'InvalidShares');
    await fails(list(b, 1n, 1n, { deadline: 1 }), b.market, 'InvalidDeadline');
    await fails(list(b, 1n, 1n, { deadline: await soon(32) }), b.market, 'InvalidDeadline');
    await fails(b.market.write.list([b.dollar.address, 1n, await soon(), ...(await seal(1n, b.market.address, ada))], { account: ada.account }), b.market, 'NotACompany');
    await list(b);
    await fails(offer(b, ada, 1n, 0n), b.market, 'NotBuyer');
    await offer(b, ben, DOLLAR, 400_000n * DOLLAR);
    await fails(b.market.write.accept([0n, 0n], { account: ben.account }), b.market, 'NotSeller');
    await fails(b.market.write.cancel([0n], { account: ben.account }), b.market, 'NotSeller');
    await fails(b.market.write.takeBack([0n, 0n], { account: cara.account }), b.market, 'NotBuyer');
    await b.market.write.accept([0n, 0n], { account: ada.account });
    await fails(offer(b, cara, DOLLAR, 0n), b.market, 'ListingClosed');
    await fails(b.market.write.takeBack([0n, 0n], { account: ben.account }), b.market, 'OfferClosed');
  });

  void it('treats a price above the limit as zero', async () => {
    const b = await setup();
    await list(b);
    await offer(b, ben, 2n ** 63n, 1_000n * DOLLAR);
    const [o] = await offers(b);
    assert.equal(await clear(o!.price), 0n);
    assert.equal(await clear(o!.shown), 0n);
  });

  void it('keeps the least price from buyers and a low offer from the seller', async () => {
    const b = await setup();
    await list(b);
    await offer(b, ben, 150_000n, 100_000n * DOLLAR);
    await offer(b, cara, 250_000n, 100_000n * DOLLAR);
    const { least } = await listing(b);
    const [low, good] = await offers(b);
    const read = (euint64: Hex, who: Wallet) => fhevm.helpers.decryptUint64({ euint64, contractAddress: b.market.address, userAddress: who.account.address });
    assert.equal(await read(least, ada), 200_000n);
    assert.equal(await read(low!.price, ben), 150_000n);
    assert.equal(await read(low!.shown, ada), 0n);
    assert.equal(await read(good!.shown, ada), 250_000n);
    for (const who of [ben, cara, founder, stranger]) await assert.rejects(read(least, who));
    for (const who of [ada, cara, founder, stranger]) for (const h of [low!.price, low!.held]) await assert.rejects(read(h, who));
    // The buyer must not learn whether the price was high enough.
    for (const who of [ben, cara, founder, stranger]) await assert.rejects(read(low!.shown, who));
  });

  void it('looks the same from outside whether an offer was high enough or not', async () => {
    const seen = [];
    for (const price of [150_000n, 250_000n]) {
      const b = await setup();
      await list(b);
      const hash = await offer(b, ben, price, 100_000n * DOLLAR);
      const receipt = await (await viem.getPublicClient()).getTransactionReceipt({ hash });
      seen.push([receipt.logs.length, receipt.logs.map((l) => l.topics[0]).join(), (await offers(b))[0]!.state].join('|'));
    }
    assert.equal(seen[0], seen[1]);
  });

  void it('stays inside Zama’s compute limit', async () => {
    const b = await setup();
    await list(b);
    await offer(b, ben, 250_000n, 500_000n * DOLLAR);
    await b.market.write.accept([0n, 0n], { account: ada.account });
    // Wallets that already have balances cost the most.
    await list(b);
    for (const hash of [await offer(b, ben, 250_000n, 0n, 1n), await b.market.write.accept([1n, 0n], { account: ada.account })]) {
      const { globalHCU, maxHCUDepth } = await fhevm.computeTransactionHCU(hash);
      console.log({ globalHCU, maxHCUDepth });
      assert.ok(globalHCU < 20_000_000 && maxHCUDepth < 5_000_000);
    }
  });
});
