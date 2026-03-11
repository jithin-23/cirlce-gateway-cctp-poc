import {
  createPublicClient,
  getContract,
  http,
  formatUnits,
  type Address,
} from "viem";
import {
  account,
  chainConfigs,
  GATEWAY_WALLET_ADDRESS,
  type ChainKey,
} from "../config.js";

// ── GatewayWallet balance-view ABI ──────────────────────────────────
const gatewayWalletBalanceAbi = [
  {
    type: "function",
    name: "totalBalance",
    inputs: [
      { name: "token", type: "address" },
      { name: "depositor", type: "address" },
    ],
    outputs: [{ name: "", type: "uint256" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "availableBalance",
    inputs: [
      { name: "token", type: "address" },
      { name: "depositor", type: "address" },
    ],
    outputs: [{ name: "", type: "uint256" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "withdrawingBalance",
    inputs: [
      { name: "token", type: "address" },
      { name: "depositor", type: "address" },
    ],
    outputs: [{ name: "", type: "uint256" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "withdrawableBalance",
    inputs: [
      { name: "token", type: "address" },
      { name: "depositor", type: "address" },
    ],
    outputs: [{ name: "", type: "uint256" }],
    stateMutability: "view",
  },
] as const;

// ── Domain map (same as balances.ts) ────────────────────────────────
const DOMAINS: Record<string, number> = {
  sepolia: 0,
  avalancheFuji: 1,
  baseSepolia: 6,
  arcTestnet: 26,
  hyperliquidEvmTestnet: 19,
  seiTestnet: 16,
  sonicTestnet: 13,
  worldchainSepolia: 14,
};

const GATEWAY_API_BASE = "https://gateway-api-testnet.circle.com";

// ── Helpers ─────────────────────────────────────────────────────────

/** Call the Gateway `/v1/balances` REST API and print results. */
async function fetchGatewayApiBalances(depositor: string) {
  const body = {
    token: "USDC",
    sources: Object.entries(DOMAINS).map(([_, domain]) => ({
      domain,
      depositor,
    })),
  };

  const res = await fetch(`${GATEWAY_API_BASE}/v1/balances`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  const result = await res.json();

  let total = 0;
  for (const balance of result.balances) {
    const chain =
      Object.keys(DOMAINS).find((key) => DOMAINS[key] === balance.domain) ||
      `Domain ${balance.domain}`;
    const amount = parseFloat(balance.balance);
    console.log(`    ${chain}: ${amount.toFixed(6)} USDC`);
    total += amount;
  }
  console.log(`    Total (API): ${total.toFixed(6)} USDC`);
}

/** Call the four on-chain GatewayWallet balance view functions for each chain. */
async function fetchOnChainBalances(depositor: Address) {
  for (const [chainName, config] of Object.entries(chainConfigs)) {
    const client = createPublicClient({
      chain: config.chain,
      transport: http(),
    });

    const wallet = getContract({
      address: GATEWAY_WALLET_ADDRESS,
      abi: gatewayWalletBalanceAbi,
      client,
    });

    const token = config.usdcAddress;

    try {
      const [total, available, withdrawing, withdrawable] = await Promise.all([
        wallet.read.totalBalance([token, depositor]),
        wallet.read.availableBalance([token, depositor]),
        wallet.read.withdrawingBalance([token, depositor]),
        wallet.read.withdrawableBalance([token, depositor]),
      ]);

      console.log(`    ${chainName}:`);
      console.log(`      totalBalance       : ${formatUnits(total, 6)} USDC`);
      console.log(
        `      availableBalance   : ${formatUnits(available, 6)} USDC`,
      );
      console.log(
        `      withdrawingBalance : ${formatUnits(withdrawing, 6)} USDC`,
      );
      console.log(
        `      withdrawableBalance: ${formatUnits(withdrawable, 6)} USDC`,
      );
    } catch (err) {
      console.log(
        `    ${chainName}: (error reading balances — ${(err as Error).message})`,
      );
    }
  }
}

// ── Public API ──────────────────────────────────────────────────────

/**
 * Log all balance information — Gateway API + on-chain contract reads.
 * @param label A header label like "BEFORE /transfer" for easy diffing.
 */
export async function logAllBalances(label: string) {
  const depositor = account.address;

  console.log(`\n${"=".repeat(60)}`);
  console.log(`  ${label}`);
  console.log(`${"=".repeat(60)}`);
  console.log(`  Depositor: ${depositor}\n`);

  console.log("  ── Gateway /balance API ──");
  await fetchGatewayApiBalances(depositor);

  console.log("\n  ── On-chain GatewayWallet balances ──");
  await fetchOnChainBalances(depositor);

  console.log(`${"=".repeat(60)}\n`);
}
