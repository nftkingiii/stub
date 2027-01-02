// Deploys Stub to the local chain and writes the addresses the web app reads.
import { readFileSync, writeFileSync } from 'node:fs';
import { Identity } from '@semaphore-protocol/identity';
import { createPublicClient, createWalletClient, http } from 'viem';
import { mnemonicToAccount } from 'viem/accounts';
import { hardhat } from 'viem/chains';

const account = mnemonicToAccount('test test test test test test test test test test test junk');
const reader = createPublicClient({ chain: hardhat, transport: http() });
const wallet = createWalletClient({ account, chain: hardhat, transport: http() });

const artifact = (path) => JSON.parse(readFileSync(new URL(`../artifacts/${path}.json`, import.meta.url)));
/** `library` fills every link slot in the bytecode. Only Semaphore has any, all for PoseidonT3. */
async function deploy(path, args = [], library = '') {
  const { abi, bytecode } = artifact(path);
  const linked = bytecode.replace(/__\$[0-9a-f]{34}\$__/g, library.slice(2).toLowerCase());
  const hash = await wallet.deployContract({ abi, bytecode: linked, args });
  return (await reader.waitForTransactionReceipt({ hash })).contractAddress;
}

const dollar = await deploy('contracts/mocks/TestDollar.sol/TestDollar');
const verifier = await deploy('@semaphore-protocol/contracts/base/SemaphoreVerifier.sol/SemaphoreVerifier');
const poseidon = await deploy('poseidon-solidity/PoseidonT3.sol/PoseidonT3');
const semaphore = await deploy('@semaphore-protocol/contracts/Semaphore.sol/Semaphore', [verifier], poseidon);
// The demo's Lawyer checks investors. Four made-up investors give a buyer someone to hide among.
const checker = mnemonicToAccount('test test test test test test test test test test test junk', { addressIndex: 4 });
const eligibility = await deploy('contracts/StubEligibility.sol/StubEligibility', [semaphore, checker.address]);
const { abi } = artifact('contracts/StubEligibility.sol/StubEligibility');
for (let i = 1; i <= 4; i++) {
  const hash = await wallet.writeContract({
    account: checker, address: eligibility, abi, functionName: 'addInvestor', args: [new Identity(`made-up investor ${i}`).commitment],
  });
  await reader.waitForTransactionReceipt({ hash });
}
const registry = await deploy('contracts/StubRegistry.sol/StubRegistry', [dollar, eligibility]);
const trade = await deploy('contracts/StubTrade.sol/StubTrade', [dollar, registry]);
const market = await deploy('contracts/StubMarket.sol/StubMarket', [dollar, registry]);
writeFileSync(
  new URL('../web/.env.local', import.meta.url),
  `VITE_CHAIN=local\nVITE_REGISTRY=${registry}\nVITE_DOLLAR=${dollar}\nVITE_TRADE=${trade}\nVITE_MARKET=${market}\n`,
);
console.log({ registry, dollar, eligibility, trade, market });
