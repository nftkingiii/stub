// Deploys Stub to BSC testnet: Semaphore, the investor list, the registry and private share sales.
// node --env-file=.env.testnet scripts/testnet.mjs
// Addresses go to docs/testnet.json after each step, so a second run carries on where the first stopped.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createPublicClient, createWalletClient, formatEther, http } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { bscTestnet as chain } from 'viem/chains';

const CUSDC_MOCK = '0xbD875FBC6048461f703691793049Da082CeF9e78'; // Zama's registry, bsc_testnet
const { BSC_TESTNET_PRIVATE_KEY: key, BSC_TESTNET_LAWYER_KEY: checkerKey } = process.env;
if (!key || !checkerKey) throw new Error('Set BSC_TESTNET_PRIVATE_KEY and BSC_TESTNET_LAWYER_KEY first.');
const transport = http(process.env.BSC_TESTNET_RPC_URL || 'https://bsc-testnet-rpc.publicnode.com', { retryCount: 5, retryDelay: 800 });
const account = privateKeyToAccount(key);
const checker = privateKeyToAccount(checkerKey).address;
const reader = createPublicClient({ chain, transport, pollingInterval: 1000 });
const wallet = createWalletClient({ account, chain, transport });
const file = new URL('../docs/testnet.json', import.meta.url);
const saved = existsSync(file) ? JSON.parse(readFileSync(file)) : {};

const before = await reader.getBalance({ address: account.address });
console.log('Deployer', account.address, formatEther(before), 'tBNB');
const artifact = (path) => JSON.parse(readFileSync(new URL(`../artifacts/${path}.json`, import.meta.url)));
async function deploy(name, path, args = [], library = '') {
  if (saved[name]) return saved[name].address;
  const { abi, bytecode } = artifact(path);
  const linked = bytecode.replace(/__\$[0-9a-f]{34}\$__/g, library.slice(2).toLowerCase());
  const hash = await wallet.deployContract({ abi, bytecode: linked, args });
  const receipt = await reader.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success') throw new Error(`${name} failed: ${hash}`);
  saved[name] = { address: receipt.contractAddress, tx: hash };
  writeFileSync(file, `${JSON.stringify(saved, null, 2)}\n`);
  console.log(name, receipt.contractAddress, 'gas', String(receipt.gasUsed), hash);
  return receipt.contractAddress;
}

const verifier = await deploy('semaphoreVerifier', '@semaphore-protocol/contracts/base/SemaphoreVerifier.sol/SemaphoreVerifier');
const poseidon = await deploy('poseidonT3', 'poseidon-solidity/PoseidonT3.sol/PoseidonT3');
const semaphore = await deploy('semaphore', '@semaphore-protocol/contracts/Semaphore.sol/Semaphore', [verifier], poseidon);
const eligibility = await deploy('eligibility', 'contracts/StubEligibility.sol/StubEligibility', [semaphore, checker]);
const registry = await deploy('registry', 'contracts/StubRegistry.sol/StubRegistry', [CUSDC_MOCK, eligibility]);
await deploy('trade', 'contracts/StubTrade.sol/StubTrade', [CUSDC_MOCK, registry]);
await deploy('market', 'contracts/StubMarket.sol/StubMarket', [CUSDC_MOCK, registry]);

const { abi } = artifact('contracts/StubRegistry.sol/StubRegistry');
console.log({
  paymentToken: await reader.readContract({ address: registry, abi, functionName: 'paymentToken' }),
  eligibility: await reader.readContract({ address: registry, abi, functionName: 'eligibility' }),
  checker,
  spent: formatEther(before - (await reader.getBalance({ address: account.address }))),
});
