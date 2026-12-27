import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { Group } from '@semaphore-protocol/group';
import { Identity } from '@semaphore-protocol/identity';
import { generateProof } from '@semaphore-protocol/proof';
import { network } from 'hardhat';

const { viem } = await network.connect();
const [checker, buyer, rival, company, otherCompany] = await viem.getWalletClients();
// The prover's worker threads would keep the test run alive.
after(() => (globalThis as { curve_bn128?: { terminate(): Promise<void> } }).curve_bn128?.terminate());
const files = { wasm: 'web/public/zk/semaphore-10.wasm', zkey: 'web/public/zk/semaphore-10.zkey' };
const investors = Array.from({ length: 6 }, (_, i) => new Identity(`investor ${i}`));

async function setup() {
  const verifier = await viem.deployContract('SemaphoreVerifier');
  const poseidon = await viem.deployContract('PoseidonT3');
  const semaphore = await viem.deployContract('Semaphore', [verifier.address], { libraries: { PoseidonT3: poseidon.address } });
  const list = await viem.deployContract('StubEligibility', [semaphore.address, checker.account.address]);
  for (const { commitment } of investors) await list.write.addInvestor([commitment]);
  return { semaphore, list };
}
type List = Awaited<ReturnType<typeof setup>>['list'];

async function proofFor(list: List, who: Identity, wallet: string, target: string, codes?: bigint[]) {
  const p = await generateProof(who, new Group(codes ?? [...(await list.read.codes())]), BigInt(wallet), BigInt(target), 10, files);
  return {
    merkleTreeDepth: BigInt(p.merkleTreeDepth),
    merkleTreeRoot: BigInt(p.merkleTreeRoot),
    nullifier: BigInt(p.nullifier),
    message: BigInt(p.message),
    scope: BigInt(p.scope),
    points: p.points.map(BigInt) as unknown as readonly [bigint, bigint, bigint, bigint, bigint, bigint, bigint, bigint],
  };
}
const fails = (action: Promise<unknown>, list: List, name: string) =>
  viem.assertions.revertWithCustomError(action as never, list as never, name as never);
const B = buyer.account.address;
const C = company.account.address;

void describe('zero-knowledge eligibility', () => {
  void it('clears a checked investor for one company, with a real proof', async () => {
    const { list } = await setup();
    await list.write.prove([C, await proofFor(list, investors[2], B, C)], { account: buyer.account });
    assert.equal(await list.read.isEligible([C, B]), true);
    assert.equal(await list.read.isEligible([otherCompany.account.address, B]), false);
    assert.equal(await list.read.isEligible([C, rival.account.address]), false);
  });

  void it('gives nothing in the transaction that matches a code on the list', async () => {
    const { list } = await setup();
    const proof = await proofFor(list, investors[2], B, C);
    const sent = [proof.merkleTreeRoot, proof.nullifier, proof.message, proof.scope, ...proof.points];
    for (const code of await list.read.codes()) assert.ok(!sent.includes(code));
  });

  void it('refuses a stolen proof, and theft does not use it up', async () => {
    const { list, semaphore } = await setup();
    const proof = await proofFor(list, investors[1], B, C);
    await fails(list.write.prove([C, proof], { account: rival.account }), list, 'WrongWallet');
    await fails(list.write.prove([C, { ...proof, message: BigInt(rival.account.address) }], { account: rival.account }), list, 'InvalidProof');
    await semaphore.write.validateProof([await list.read.groupId(), proof], { account: rival.account });
    await list.write.prove([C, proof], { account: buyer.account });
    assert.equal(await list.read.isEligible([C, B]), true);
  });

  void it('refuses a proof made for another company', async () => {
    const { list } = await setup();
    const proof = await proofFor(list, investors[1], B, C);
    const other = otherCompany.account.address;
    await fails(list.write.prove([other, proof], { account: buyer.account }), list, 'WrongCompany');
    await fails(list.write.prove([other, { ...proof, scope: BigInt(other) }], { account: buyer.account }), list, 'InvalidProof');
  });

  void it('lets one investor clear only one wallet per company', async () => {
    const { list } = await setup();
    await list.write.prove([C, await proofFor(list, investors[3], B, C)], { account: buyer.account });
    const second = await proofFor(list, investors[3], rival.account.address, C);
    await fails(list.write.prove([C, second], { account: rival.account }), list, 'AlreadyUsed');
    await list.write.prove([otherCompany.account.address, await proofFor(list, investors[3], B, otherCompany.account.address)], { account: buyer.account });
  });

  void it('refuses someone who is not on the list, even with a list of their own', async () => {
    const { list, semaphore } = await setup();
    const outsider = new Identity('outsider');
    await assert.rejects(proofFor(list, outsider, B, C));
    const forged = await proofFor(list, outsider, B, C, [outsider.commitment, ...(await list.read.codes())]);
    await viem.assertions.revertWithCustomError(
      list.write.prove([C, forged], { account: buyer.account }) as never, semaphore as never, 'Semaphore__MerkleTreeRootIsNotPartOfTheGroup' as never);
  });

  void it('lets only the checker add investors, and nobody go around the list', async () => {
    const { list, semaphore } = await setup();
    const code = new Identity('outsider').commitment;
    await fails(list.write.addInvestor([code], { account: buyer.account }), list, 'NotChecker');
    const group = await list.read.groupId();
    await assert.rejects(semaphore.write.addMember([group, code], { account: buyer.account }));
    await assert.rejects(semaphore.write.addMember([group, code], { account: checker.account }));
    await assert.rejects(list.write.addInvestor([investors[0].commitment]));
  });

  void it('still takes a proof made just before someone else was added', async () => {
    const { list } = await setup();
    const proof = await proofFor(list, investors[4], B, C);
    await list.write.addInvestor([new Identity('late').commitment]);
    await list.write.prove([C, proof], { account: buyer.account });
    assert.equal(await list.read.isEligible([C, B]), true);
  });
});
