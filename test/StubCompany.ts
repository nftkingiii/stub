import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { network } from 'hardhat';
import { getAddress, zeroAddress, type Address, type Hex } from 'viem';

const AUTHORISED = 10_000_000n;
const DOLLAR = 1_000_000n;
const connection = await network.create();
const { fhevm, viem, networkHelpers } = connection;
const [founder, ada, ben, chi, buyer, lawyer, stranger, rival, third] = await viem.getWalletClients();
type Wallet = typeof founder;

async function seal(value: bigint, contractAddress: Address, wallet: Wallet) {
  const sealed = await fhevm.helpers.encryptUint64({ value, contractAddress, userAddress: wallet.account.address });
  return [sealed.externalEuint64, sealed.inputProof] as const;
}

async function setup() {
  const dollar = await viem.deployContract('TestDollar');
  const eligibility = await viem.deployContract('TestEligibility');
  const registry = await viem.deployContract('StubRegistry', [dollar.address, eligibility.address]);
  await registry.write.create(['Kolanut Labs', 'KOLA', AUTHORISED]);
  const [address] = await registry.read.companiesOf([founder.account.address]);
  const company = await viem.getContractAt('StubCompany', address);
  return { dollar, eligibility, registry, company };
}
type Company = Awaited<ReturnType<typeof setup>>['company'];
type Dollar = Awaited<ReturnType<typeof setup>>['dollar'];

async function issue(company: Company, to: Wallet, shares: bigint) {
  await company.write.admit([to.account.address, true]);
  await company.write.issue([to.account.address, ...(await seal(shares, company.address, founder))]);
}

const read = (handle: Hex, contractAddress: Address, wallet: Wallet) =>
  fhevm.helpers.decryptUint64({ euint64: handle, contractAddress, userAddress: wallet.account.address });
const sharesOf = async (company: Company, who: Wallet, reader = who) =>
  read(await company.read.confidentialBalanceOf([who.account.address]), company.address, reader);
const dollarsOf = async (dollar: Dollar, who: Address) => {
  const handle = await dollar.read.confidentialBalanceOf([who]);
  return BigInt(handle) === 0n ? 0n : fhevm.cleartextDb.readUint64({ euint64: handle });
};
const now = async () => BigInt(await networkHelpers.time.latest());
const soon = async () => Number((await now()) + 86_400n);

/** Gives a buyer money and places their sealed bid. */
async function bid(company: Company, dollar: Dollar, who: Wallet, price: bigint, wallet: bigint) {
  if (wallet) await dollar.write.mint([who.account.address, wallet]);
  await dollar.write.setOperator([company.address, Number((await now()) + 3600n)], { account: who.account });
  await company.write.makeOffer([...(await seal(price, company.address, who))], { account: who.account });
}

async function withHolders() {
  const base = await setup();
  await issue(base.company, ada, 6_000_000n);
  await issue(base.company, ben, 3_000_000n);
  await issue(base.company, chi, 500_000n);
  return base;
}

const setMinimum = async (company: Company, who: Wallet, price: bigint) =>
  company.write.sealMinimum([...(await seal(price, company.address, who))], { account: who.account });

type Minimums = [Wallet, bigint][];
async function withOffer(price: bigint, wallet: bigint, minimums: Minimums = [[ada, 1n], [ben, 1n], [chi, 1n]]) {
  const base = await withHolders();
  const deadline = await soon();
  await base.company.write.inviteBuyer([buyer.account.address, deadline]);
  for (const [who, minimum] of minimums) await setMinimum(base.company, who, minimum);
  await bid(base.company, base.dollar, buyer, price, wallet);
  return { ...base, deadline };
}

async function fundedAnswer(company: Company) {
  const { funded } = await company.read.currentOffer();
  return fhevm.helpers.decryptPublicBoolWithSignatures({ ebool: funded });
}
async function agreedAnswer(company: Company) {
  await company.write.countHolders({ account: stranger.account });
  const { result } = await company.read.currentOffer();
  const { clearValue, checkSignaturesArgs } = await fhevm.helpers.decryptPublicUint8WithSignatures({ euint8: result });
  return { clearValue: Number(clearValue), checkSignaturesArgs };
}
async function accept(company: Company) {
  const answer = await agreedAnswer(company);
  await company.write.acceptOffer([answer.clearValue, answer.checkSignaturesArgs.decryptionProof]);
}
const fails = (promise: Promise<unknown>, company: Company, error: string) =>
  viem.assertions.revertWithCustomError(promise as Promise<Hex>, company as never, error as never);

void describe('issuing shares', () => {
  void it('shows each holder their own shares and the founder all of them', async () => {
    const { company } = await withHolders();
    assert.equal(await sharesOf(company, ada), 6_000_000n);
    assert.equal(await sharesOf(company, ben), 3_000_000n);
    assert.equal(await sharesOf(company, ben, founder), 3_000_000n);
    assert.equal(await read(await company.read.confidentialTotalSupply(), company.address, founder), 9_500_000n);
    assert.equal((await company.read.certificates()).length, 3);
  });

  void it('does not let one holder or a stranger read another balance', async () => {
    const { company } = await withHolders();
    await assert.rejects(sharesOf(company, ada, ben));
    await assert.rejects(sharesOf(company, ada, stranger));
  });

  void it('issues nothing past the authorised count, and exactly up to it', async () => {
    const { company } = await withHolders();
    await issue(company, ada, 500_001n);
    assert.equal(await sharesOf(company, ada), 6_000_000n);
    await issue(company, ada, 2n ** 64n - 1n);
    assert.equal(await sharesOf(company, ada), 6_000_000n);
    const certificates = await company.read.certificates();
    assert.equal(await read(certificates[3].shares, company.address, ada), 0n);
    await issue(company, ada, 500_000n);
    assert.equal(await sharesOf(company, ada), 6_500_000n);
  });

  void it('is only open to the owner, for admitted wallets', async () => {
    const { company } = await setup();
    await fails(
      company.write.issue([ada.account.address, ...(await seal(1n, company.address, founder))]),
      company,
      'NotAdmitted',
    );
    await fails(company.write.admit([ada.account.address, true], { account: ada.account }), company, 'NotOwner');
    await fails(
      company.write.issue([ada.account.address, ...(await seal(1n, company.address, ada))], { account: ada.account }),
      company,
      'NotOwner',
    );
  });
});

void describe('moving shares', () => {
  const send = async (company: Company, from: Wallet, to: Address, amount: bigint) =>
    company.write.confidentialTransfer([to, ...(await seal(amount, company.address, from))], { account: from.account });

  void it('moves shares between admitted wallets', async () => {
    const { company } = await withHolders();
    await send(company, ada, ben.account.address, 1_000_000n);
    assert.equal(await sharesOf(company, ada), 5_000_000n);
    assert.equal(await sharesOf(company, ben), 4_000_000n);
    assert.equal(await sharesOf(company, ada, founder), 5_000_000n);
  });

  void it('refuses a wallet the company has not admitted, even after it was removed', async () => {
    const { company } = await withHolders();
    await fails(send(company, ada, stranger.account.address, 1n), company, 'NotAdmitted');
    await company.write.admit([ben.account.address, false]);
    await fails(send(company, ada, ben.account.address, 1n), company, 'NotAdmitted');
  });

  void it('moves nothing when the sender holds too few or none', async () => {
    const { company } = await withHolders();
    await send(company, chi, ben.account.address, 500_001n);
    assert.equal(await sharesOf(company, chi), 500_000n);
    assert.equal(await sharesOf(company, ben), 3_000_000n);
    await send(company, stranger, ben.account.address, 5n);
    assert.equal(await sharesOf(company, ben), 3_000_000n);
  });

  void it('keeps a self transfer neutral', async () => {
    const { company } = await withHolders();
    await send(company, ada, ada.account.address, 10n);
    assert.equal(await sharesOf(company, ada), 6_000_000n);
  });
});

void describe('views', () => {
  void it('opens a balance to a viewer and records it', async () => {
    const { company } = await withHolders();
    await assert.rejects(sharesOf(company, ada, lawyer));
    await company.write.openView([lawyer.account.address, [ada.account.address, zeroAddress], 'Series A review']);
    assert.equal(await sharesOf(company, ada, lawyer), 6_000_000n);
    assert.equal(await read(await company.read.confidentialTotalSupply(), company.address, lawyer), 9_500_000n);
    await assert.rejects(sharesOf(company, ben, lawyer));
    const [first, second] = await company.read.views();
    assert.equal(first.viewer, getAddress(lawyer.account.address));
    assert.equal(first.subject, getAddress(ada.account.address));
    assert.equal(first.openedBy, getAddress(founder.account.address));
    assert.equal(first.purpose, 'Series A review');
    assert.equal(second.subject, zeroAddress);
  });

  void it('does not follow a balance after it changes', async () => {
    const { company } = await withHolders();
    await company.write.openView([lawyer.account.address, [ada.account.address], 'Review']);
    await issue(company, ada, 1n);
    await assert.rejects(sharesOf(company, ada, lawyer));
  });

  void it('lets a holder open their own record only', async () => {
    const { company } = await withHolders();
    await company.write.openView([lawyer.account.address, [ben.account.address], 'Mortgage'], { account: ben.account });
    assert.equal(await sharesOf(company, ben, lawyer), 3_000_000n);
    for (const subject of [ada.account.address, zeroAddress])
      await fails(
        company.write.openView([ben.account.address, [subject], 'Peek'], { account: ben.account }),
        company,
        'NotYourRecord',
      );
  });

  void it('rejects a view with no purpose or nothing behind it', async () => {
    const { company } = await withHolders();
    await fails(company.write.openView([lawyer.account.address, [ada.account.address], '']), company, 'InvalidPurpose');
    await fails(
      company.write.openView([lawyer.account.address, [stranger.account.address], 'x']),
      company,
      'NothingToView',
    );
  });
});

void describe('share proofs', () => {
  const prove = async (company: Company, who: Wallet, viewer: Wallet, atLeast: bigint, why = 'Mortgage') =>
    company.write.proveAtLeast([viewer.account.address, ...(await seal(atLeast, company.address, who)), why], { account: who.account });
  const answerFor = async (company: Company, reader: Wallet, i = 0) =>
    fhevm.helpers.decryptBool({
      ebool: (await company.read.proofs())[i].answer,
      contractAddress: company.address,
      userAddress: reader.account.address,
    });

  // Ben holds 3,000,000.
  void it('answers yes at the exact number and no at one more', async () => {
    const { company } = await withHolders();
    await prove(company, ben, lawyer, 3_000_000n);
    await prove(company, ben, lawyer, 3_000_001n);
    assert.equal(await answerFor(company, lawyer, 0), true);
    assert.equal(await answerFor(company, lawyer, 1), false);
    assert.equal(await answerFor(company, ben, 0), true);
    const [first] = await company.read.proofs();
    assert.equal(await read(first.atLeast, company.address, lawyer), 3_000_000n);
    assert.equal(first.holder, getAddress(ben.account.address));
    assert.equal(first.purpose, 'Mortgage');
  });

  void it('never shows the viewer the balance, or anyone else the question and answer', async () => {
    const { company } = await withHolders();
    await prove(company, ben, lawyer, 100_000n);
    assert.equal(await answerFor(company, lawyer), true);
    await assert.rejects(sharesOf(company, ben, lawyer));
    const [{ atLeast }] = await company.read.proofs();
    for (const other of [founder, ada, stranger]) {
      await assert.rejects(answerFor(company, other));
      await assert.rejects(read(atLeast, company.address, other));
    }
  });

  void it('is only for holders, about themselves, with a reason', async () => {
    const { company } = await withHolders();
    await fails(prove(company, founder, lawyer, 1n), company, 'NotHolder');
    await fails(prove(company, stranger, lawyer, 1n), company, 'NotHolder');
    await fails(prove(company, ben, ben, 1n), company, 'InvalidAddress');
    await fails(prove(company, ben, lawyer, 1n, ''), company, 'InvalidPurpose');
  });

  void it('keeps the answer it gave when the balance changes later', async () => {
    const { company } = await withHolders();
    await prove(company, chi, lawyer, 500_001n);
    await issue(company, chi, 1n);
    assert.equal(await answerFor(company, lawyer), false);
    await prove(company, chi, lawyer, 500_001n);
    assert.equal(await answerFor(company, lawyer, 1), true);
  });
});

void describe('selling the company', () => {
  const PRICE = (DOLLAR * 5n) / 4n; // $1.25
  const COST = 9_500_000n * PRICE;

  void it('pays every holder exactly, empties escrow and hands over the company', async () => {
    const { company, dollar } = await withOffer(PRICE, COST + 7n);
    assert.equal((await fundedAnswer(company)).clearValue, true);
    assert.equal(await dollarsOf(dollar, buyer.account.address), 7n);
    await accept(company);
    for (const holder of [ada, ben, chi])
      await company.write.payHolder([holder.account.address], { account: stranger.account });

    assert.equal(await dollarsOf(dollar, ada.account.address), 6_000_000n * PRICE);
    assert.equal(await dollarsOf(dollar, ben.account.address), 3_000_000n * PRICE);
    assert.equal(await dollarsOf(dollar, chi.account.address), 500_000n * PRICE);
    assert.equal(await dollarsOf(dollar, company.address), 0n);
    assert.equal(await sharesOf(company, buyer), 9_500_000n);
    assert.equal(await sharesOf(company, ada), 0n);
    assert.equal(await company.read.owner(), getAddress(buyer.account.address));
    assert.deepEqual(await company.read.holders(), [getAddress(buyer.account.address)]);
    assert.equal((await company.read.currentOffer()).stage, 0);
    assert.equal(await read(await company.read.confidentialTotalSupply(), company.address, buyer), 9_500_000n);
  });

  void it('keeps the price from holders until it is accepted, and from strangers always', async () => {
    const { company } = await withOffer(PRICE, COST);
    const { price } = await company.read.currentOffer();
    assert.equal(await read(price, company.address, founder), PRICE);
    await assert.rejects(read(price, company.address, ada));
    await accept(company);
    await company.write.payHolder([ada.account.address]);
    assert.equal(await read(price, company.address, ada), PRICE);
    await assert.rejects(read(price, company.address, stranger));
  });

  void it('pays nobody twice and nobody who is not a holder', async () => {
    const { company } = await withOffer(PRICE, COST);
    await fails(company.write.payHolder([ada.account.address]), company, 'WrongStage');
    await accept(company);
    await company.write.payHolder([ada.account.address]);
    await fails(company.write.payHolder([ada.account.address]), company, 'AlreadyPaid');
    await fails(company.write.payHolder([stranger.account.address]), company, 'NotHolder');
    await fails(company.write.payHolder([buyer.account.address]), company, 'NotHolder');
  });

  void it('stops a holder giving shares to the buyer without being paid', async () => {
    const { company } = await withOffer(PRICE, COST);
    await accept(company);
    await fails(
      company.write.confidentialTransfer([buyer.account.address, ...(await seal(5n, company.address, ada))], {
        account: ada.account,
      }),
      company,
      'SharesFrozen',
    );
  });

  void it('freezes issuing and transfers while an offer is open', async () => {
    const { company } = await withOffer(PRICE, COST);
    await fails(
      company.write.issue([ada.account.address, ...(await seal(1n, company.address, founder))]),
      company,
      'SharesFrozen',
    );
    await fails(
      company.write.confidentialTransfer([ben.account.address, ...(await seal(1n, company.address, ada))], {
        account: ada.account,
      }),
      company,
      'SharesFrozen',
    );
  });

  for (const [label, price, wallet] of [
    ['one unit short', PRICE, COST - 1n],
    ['priced at zero', 0n, COST],
    ['priced past the overflow limit', 2n ** 64n - 1n, COST],
  ] as const)
    void it(`cannot accept an offer ${label}, and the buyer keeps their money`, async () => {
      const { company, dollar } = await withOffer(price, wallet);
      assert.equal((await fundedAnswer(company)).clearValue, false);
      const answer = await agreedAnswer(company);
      assert.equal(answer.clearValue, 0);
      const proof = answer.checkSignaturesArgs.decryptionProof;
      await fails(company.write.acceptOffer([0, proof]), company, 'HoldersDeclined');
      await assert.rejects(company.write.acceptOffer([1, proof]));
      await company.write.closeOffer();
      assert.equal(await dollarsOf(dollar, buyer.account.address), wallet);
    });

  void it('rejects a yes reused from another company, and a funded answer passed off as a yes', async () => {
    const good = await withOffer(PRICE, COST);
    const proof = (await agreedAnswer(good.company)).checkSignaturesArgs.decryptionProof;
    const refused = await withOffer(PRICE, COST, []);
    assert.equal((await agreedAnswer(refused.company)).clearValue, 0);
    const money = (await fundedAnswer(refused.company)).checkSignaturesArgs.decryptionProof;
    await assert.rejects(refused.company.write.acceptOffer([1, money]));
    await assert.rejects(refused.company.write.acceptOffer([1, proof]));
    const bad = await withOffer(PRICE, 1n);
    await bad.company.write.countHolders();
    await assert.rejects(bad.company.write.acceptOffer([1, proof]));
  });

  void it('refunds in full when the founder declines, then unfreezes', async () => {
    const { company, dollar } = await withOffer(PRICE, COST);
    assert.equal(await dollarsOf(dollar, buyer.account.address), 0n);
    await company.write.closeOffer();
    assert.equal(await dollarsOf(dollar, buyer.account.address), COST);
    assert.equal(await dollarsOf(dollar, company.address), 0n);
    await issue(company, ada, 1n);
    assert.equal(await sharesOf(company, ada), 6_000_001n);
  });

  void it('lets the buyer withdraw only after the deadline, when it can no longer be accepted', async () => {
    const { company, dollar, deadline } = await withOffer(PRICE, COST);
    await fails(company.write.closeOffer({ account: buyer.account }), company, 'OfferStillOpen');
    await fails(company.write.closeOffer({ account: stranger.account }), company, 'NotBuyer');
    const answer = await agreedAnswer(company);
    await networkHelpers.time.increaseTo(deadline + 1);
    await fails(
      company.write.acceptOffer([1, answer.checkSignaturesArgs.decryptionProof]),
      company,
      'OfferExpired',
    );
    await company.write.closeOffer({ account: buyer.account });
    assert.equal(await dollarsOf(dollar, buyer.account.address), COST);
  });

  void it('takes offers only from the invited buyer', async () => {
    const { company, dollar } = await withHolders();
    await fails(company.write.inviteBuyer([ada.account.address, await soon()]), company, 'AlreadyHolder');
    await company.write.inviteBuyer([buyer.account.address, await soon()]);
    await fails(bid(company, dollar, stranger, 1n, 0n), company, 'NotBuyer');
  });

  void it('can be sold again by the new owner', async () => {
    const { company, dollar } = await withOffer(PRICE, COST);
    await accept(company);
    for (const holder of [ada, ben, chi]) await company.write.payHolder([holder.account.address]);
    await company.write.inviteBuyer([stranger.account.address, await soon()], { account: buyer.account });
    await setMinimum(company, buyer, PRICE * 2n);
    await bid(company, dollar, stranger, PRICE * 2n, COST * 2n);
    const answer = await agreedAnswer(company);
    await company.write.acceptOffer([1, answer.checkSignaturesArgs.decryptionProof], { account: buyer.account });
    await company.write.payHolder([buyer.account.address]);
    assert.equal(await dollarsOf(dollar, buyer.account.address), COST * 2n);
    assert.equal(await dollarsOf(dollar, company.address), 0n);
    assert.equal(await company.read.owner(), getAddress(stranger.account.address));
  });
});

void describe('secret minimums', () => {
  const PRICE = DOLLAR;
  const COST = 9_500_000n * PRICE;
  const HIGH = PRICE + 1n;
  const agreed = async (minimums: Minimums) =>
    (await agreedAnswer((await withOffer(PRICE, COST, minimums)).company)).clearValue === 1;

  // Ada holds 6,000,000 of 9,500,000. Ben and Chi together hold 3,500,000.
  void it('says yes only when holders of more than half the shares would take the price', async () => {
    assert.equal(await agreed([[ada, PRICE], [ben, HIGH], [chi, HIGH]]), true);
    assert.equal(await agreed([[ada, HIGH], [ben, PRICE], [chi, PRICE]]), false);
  });

  void it('counts a holder with no minimum as a no', async () => {
    assert.equal(await agreed([[ada, 1n]]), true);
    assert.equal(await agreed([[ben, 1n], [chi, 1n]]), false);
    assert.equal(await agreed([]), false);
  });

  void it('treats exactly half as a no', async () => {
    const { company, dollar } = await setup();
    await issue(company, ada, 500n);
    await issue(company, ben, 500n);
    await company.write.inviteBuyer([buyer.account.address, await soon()]);
    await setMinimum(company, ada, 1n);
    await bid(company, dollar, buyer, 1n, 1000n);
    assert.equal((await fundedAnswer(company)).clearValue, true);
    assert.equal((await agreedAnswer(company)).clearValue, 0);
  });

  void it('lets only the holder read their minimum, and nobody read the count', async () => {
    const { company } = await withOffer(PRICE, COST, [[ada, 777n], [ben, HIGH]]);
    const minimum = await company.read.minimumOf([ada.account.address]);
    assert.equal(await read(minimum, company.address, ada), 777n);
    for (const other of [founder, ben, buyer, stranger]) await assert.rejects(read(minimum, company.address, other));
    await company.write.countHolders();
    const { willing } = await company.read.currentOffer();
    for (const anyone of [founder, ada, buyer, stranger]) await assert.rejects(read(willing, company.address, anyone));
    assert.equal(BigInt(await company.read.minimumOf([chi.account.address])), 0n);
  });

  void it('cannot be probed with a price that nobody pays for', async () => {
    const { company } = await withOffer(PRICE, COST - 1n, [[ada, 1n], [ben, 1n], [chi, 1n]]);
    assert.equal((await agreedAnswer(company)).clearValue, 0);
  });

  void it('is locked once an offer arrives, and open only to holders', async () => {
    const { company } = await withHolders();
    await fails(setMinimum(company, ada, 1n), company, 'WrongStage');
    await company.write.inviteBuyer([buyer.account.address, await soon()]);
    await fails(setMinimum(company, stranger, 1n), company, 'NotHolder');
    await fails(setMinimum(company, buyer, 1n), company, 'NotHolder');
    const offered = await withOffer(PRICE, COST);
    await fails(setMinimum(offered.company, ada, HIGH), offered.company, 'WrongStage');
  });

  void it('uses the last minimum a holder set', async () => {
    assert.equal(await agreed([[ada, 1n], [ada, HIGH]]), false);
    assert.equal(await agreed([[ada, HIGH], [ada, PRICE]]), true);
  });

  void it('does not carry minimums into the next sale', async () => {
    const { company, dollar } = await withOffer(PRICE, COST);
    await company.write.closeOffer();
    await company.write.inviteBuyer([buyer.account.address, await soon()]);
    assert.equal(BigInt(await company.read.minimumOf([ada.account.address])), 0n);
    await bid(company, dollar, buyer, PRICE, 0n);
    assert.equal((await fundedAnswer(company)).clearValue, true);
    assert.equal((await agreedAnswer(company)).clearValue, 0);
    await company.write.closeOffer();
    assert.equal(await dollarsOf(dollar, buyer.account.address), COST);
  });

  void it('cannot be accepted before every holder is counted, or counted twice', async () => {
    const { company } = await withOffer(PRICE, COST);
    const { funded } = await company.read.currentOffer();
    const money = await fhevm.helpers.decryptPublicBoolWithSignatures({ ebool: funded });
    await fails(company.write.acceptOffer([1, money.checkSignaturesArgs.decryptionProof]), company, 'StillCounting');
    await company.write.countHolders();
    await fails(company.write.countHolders(), company, 'WrongStage');
  });

  void it('counts more than twenty holders over several calls', async () => {
    const { company, dollar } = await setup();
    const wallets = (await viem.getWalletClients()).slice(7, 20);
    const extra = Array.from({ length: 12 }, (_, i) => getAddress(`0x${(0x1000 + i).toString(16).padStart(40, '0')}`));
    // Thirteen wallets that say yes hold 13 of 25 shares, and they sit on both sides of the first batch.
    const order = [...extra.slice(0, 10), ...wallets.map((w) => w.account.address), ...extra.slice(10)];
    for (const to of order) {
      await company.write.admit([to, true]);
      await company.write.issue([to, ...(await seal(1n, company.address, founder))]);
    }
    await company.write.inviteBuyer([buyer.account.address, await soon()]);
    for (const w of wallets) await setMinimum(company, w, 1n);
    await bid(company, dollar, buyer, 1n, 25n);
    await company.write.countHolders();
    assert.equal((await company.read.currentOffer()).counted, 20);
    assert.equal((await agreedAnswer(company)).clearValue, 1);
  });
});

void describe('sealed bids from several buyers', () => {
  const PRICE = DOLLAR;
  const SHARES = 9_500_000n;
  const all: Minimums = [[ada, PRICE], [ben, PRICE], [chi, PRICE]];

  async function auction(bids: [Wallet, bigint, bigint?][], minimums = all) {
    const base = await withHolders();
    const deadline = await soon();
    for (const [who] of bids) await base.company.write.inviteBuyer([who.account.address, deadline]);
    for (const [who, minimum] of minimums) await setMinimum(base.company, who, minimum);
    for (const [who, price, wallet] of bids) await bid(base.company, base.dollar, who, price, wallet ?? price * SHARES);
    return { ...base, deadline };
  }

  void it('sells to the highest bid, pays its price, and returns the others in full', async () => {
    const { company, dollar } = await auction([[buyer, PRICE * 2n], [rival, PRICE * 3n], [third, PRICE]]);
    const answer = await agreedAnswer(company);
    assert.equal(answer.clearValue, 2);
    await company.write.acceptOffer([2, answer.checkSignaturesArgs.decryptionProof]);
    assert.equal(await dollarsOf(dollar, buyer.account.address), PRICE * 2n * SHARES);
    assert.equal(await dollarsOf(dollar, third.account.address), PRICE * SHARES);
    for (const holder of [ada, ben, chi]) await company.write.payHolder([holder.account.address]);
    assert.equal(await dollarsOf(dollar, ada.account.address), 6_000_000n * PRICE * 3n);
    assert.equal(await dollarsOf(dollar, rival.account.address), 0n);
    assert.equal(await dollarsOf(dollar, company.address), 0n);
    assert.equal(await company.read.owner(), getAddress(rival.account.address));
    assert.equal((await company.read.bids()).length, 0);
  });

  void it('ignores a higher bid with no money behind it', async () => {
    const { company, dollar } = await auction([[buyer, PRICE], [rival, PRICE * 5n, 1n]]);
    assert.equal((await agreedAnswer(company)).clearValue, 1);
    await company.write.closeOffer();
    assert.equal(await dollarsOf(dollar, rival.account.address), 1n);
    assert.equal(await dollarsOf(dollar, buyer.account.address), PRICE * SHARES);
  });

  void it('gives a tie to the first invited', async () => {
    const { company } = await auction([[buyer, PRICE], [rival, PRICE]]);
    assert.equal((await agreedAnswer(company)).clearValue, 1);
  });

  void it('says only no when even the best bid is too low', async () => {
    const { company } = await auction([[buyer, PRICE - 2n], [rival, PRICE - 1n]]);
    const answer = await agreedAnswer(company);
    assert.equal(answer.clearValue, 0);
    const { best } = await company.read.currentOffer();
    await assert.rejects(fhevm.helpers.decryptPublicUint8WithSignatures({ euint8: best }));
    for (const who of [founder, buyer, rival, ada])
      await assert.rejects(fhevm.helpers.decryptUint8({ euint8: best, contractAddress: company.address, userAddress: who.account.address }));
  });

  void it('keeps every bid from the owner and the other buyers, and shows the owner only the best', async () => {
    const { company } = await auction([[buyer, PRICE * 2n], [rival, PRICE * 3n]]);
    const [low, high] = await company.read.bids();
    assert.equal(await read(low.price, company.address, buyer), PRICE * 2n);
    for (const [secret, others] of [[low, [founder, rival, ada]], [high, [founder, buyer, ada]]] as const)
      for (const other of others) {
        await assert.rejects(read(secret.price, company.address, other));
        await assert.rejects(read(secret.escrow, company.address, other));
      }
    const { price } = await company.read.currentOffer();
    assert.equal(await read(price, company.address, founder), PRICE * 3n);
    await assert.rejects(read(price, company.address, buyer));
  });

  void it('cannot be accepted for a bid that did not win', async () => {
    const { company } = await auction([[buyer, PRICE * 2n], [rival, PRICE * 3n]]);
    const proof = (await agreedAnswer(company)).checkSignaturesArgs.decryptionProof;
    await assert.rejects(company.write.acceptOffer([1, proof]));
    await assert.rejects(company.write.acceptOffer([3, proof]));
  });

  void it('takes one bid each, from up to five buyers who hold no shares', async () => {
    const { company, dollar } = await withHolders();
    const wallets = (await viem.getWalletClients()).slice(10, 16);
    const deadline = await soon();
    for (const w of wallets.slice(0, 5)) await company.write.inviteBuyer([w.account.address, deadline]);
    await fails(company.write.inviteBuyer([wallets[5].account.address, deadline]), company, 'TooManyBuyers');
    await fails(company.write.inviteBuyer([wallets[0].account.address, deadline]), company, 'AlreadyInvited');
    await bid(company, dollar, wallets[0], PRICE, PRICE * SHARES);
    await fails(bid(company, dollar, wallets[0], PRICE * 2n, 0n), company, 'AlreadyInvited');
    await company.write.admit([wallets[1].account.address, true]);
    await fails(issue(company, ada, 1n), company, 'SharesFrozen');
    for (const w of wallets.slice(1, 5)) await bid(company, dollar, w, PRICE * 2n, PRICE * 2n * SHARES);
    assert.equal((await company.read.currentOffer()).stage, 2);
  });

  void it('stops an invited buyer from being given shares', async () => {
    const { company } = await withHolders();
    await company.write.inviteBuyer([buyer.account.address, await soon()]);
    await fails(issue(company, buyer, 5n), company, 'AlreadyInvited');
  });

  void it('lets the owner close bidding early, once there is a bid', async () => {
    const { company, dollar } = await withHolders();
    const deadline = await soon();
    for (const w of [buyer, rival]) await company.write.inviteBuyer([w.account.address, deadline]);
    await setMinimum(company, ada, PRICE);
    await fails(company.write.closeBidding(), company, 'WrongStage');
    await bid(company, dollar, rival, PRICE, PRICE * SHARES);
    await fails(company.write.closeBidding({ account: rival.account }), company, 'NotOwner');
    await company.write.closeBidding();
    await fails(bid(company, dollar, buyer, PRICE, 0n), company, 'WrongStage');
    assert.equal((await agreedAnswer(company)).clearValue, 2);
  });

  void it('lets no bidder stop the sale before the deadline, and any bidder get everyone refunded after', async () => {
    const { company, dollar, deadline } = await auction([[buyer, PRICE], [rival, PRICE * 2n]]);
    await fails(company.write.closeOffer({ account: rival.account }), company, 'OfferStillOpen');
    await networkHelpers.time.increaseTo(deadline + 1);
    await fails(company.write.closeOffer({ account: ada.account }), company, 'NotBuyer');
    await company.write.closeOffer({ account: rival.account });
    assert.equal(await dollarsOf(dollar, buyer.account.address), PRICE * SHARES);
    assert.equal(await dollarsOf(dollar, rival.account.address), PRICE * 2n * SHARES);
    assert.equal(await dollarsOf(dollar, company.address), 0n);
  });

  void it('takes bids only from eligible buyers when the owner asks for it', async () => {
    const { company, dollar, eligibility } = await withHolders();
    await fails(company.write.setEligibleOnly([true], { account: ada.account }), company, 'NotOwner');
    await company.write.setEligibleOnly([true]);
    await company.write.inviteBuyer([buyer.account.address, await soon()]);
    await fails(bid(company, dollar, buyer, PRICE, PRICE * SHARES), company, 'NotEligible');
    await eligibility.write.set([company.address, buyer.account.address, true]);
    await bid(company, dollar, buyer, PRICE, 0n);
    await fails(company.write.setEligibleOnly([false]), company, 'WrongStage');
  });
});
