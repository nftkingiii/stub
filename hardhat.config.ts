import fhevmPlugin from '@fhevm/hardhat-plugin-v3';
import hardhatToolboxViemPlugin from '@nomicfoundation/hardhat-toolbox-viem';
import { configVariable, defineConfig } from 'hardhat/config';

export default defineConfig({
  plugins: [hardhatToolboxViemPlugin, fhevmPlugin],
  solidity: {
    version: '0.8.28',
    // The registry carries the whole company contract, so size matters more than gas here.
    settings: { optimizer: { enabled: true, runs: 1 }, evmVersion: 'cancun', metadata: { appendCBOR: false } },
    npmFilesToBuild: [
      '@semaphore-protocol/contracts/Semaphore.sol',
      '@semaphore-protocol/contracts/base/SemaphoreVerifier.sol',
      'poseidon-solidity/PoseidonT3.sol',
    ],
  },
  networks: {
    hardhatMainnet: { type: 'edr-simulated', chainType: 'l1' },
    localhost: { type: 'http', chainType: 'l1', chainId: 31337, url: 'http://127.0.0.1:8545' },
    bscTestnet: {
      type: 'http',
      chainType: 'l1',
      chainId: 97,
      url: configVariable('BSC_TESTNET_RPC_URL'),
      accounts: [configVariable('BSC_TESTNET_PRIVATE_KEY')],
    },
  },
});
