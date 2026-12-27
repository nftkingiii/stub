// Creates a BSC testnet-only deployer once. The key goes to .env.testnet and is never printed.
import { existsSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

const file = fileURLToPath(new URL('../.env.testnet', import.meta.url));
if (!existsSync(file)) writeFileSync(file, `BSC_TESTNET_PRIVATE_KEY=${generatePrivateKey()}\n`, { mode: 0o600, flag: 'wx' });
process.loadEnvFile(file);
console.log('Testnet deployer:', privateKeyToAccount(process.env.BSC_TESTNET_PRIVATE_KEY).address);
