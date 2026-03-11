import { privateKeyToAccount } from "viem/accounts";

if (!process.env.EVM_PRIVATE_KEY) {
  throw new Error("Missing EVM_PRIVATE_KEY in environment");
}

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

// Reverse lookup: domain number → chain name
const DOMAIN_TO_CHAIN = Object.fromEntries(
  Object.entries(DOMAINS).map(([name, id]) => [id, name]),
) as Record<number, string>;

interface BalanceEntry {
  domain: number;
  depositor: string;
  balance: string; // decimal string, e.g. "10.000000"
}

interface DepositEntry {
  depositor: string;
  domain: number;
  transactionHash: string;
  amount: string;      // base units, e.g. "10000000" = 10 USDC
  status: string;      // "pending"
  blockHeight: string;
  blockHash: string;
  blockTimestamp: string;
}

async function main() {
  const account = privateKeyToAccount(
    process.env.EVM_PRIVATE_KEY as `0x${string}`,
  );
  const depositor = account.address;

  console.log(`Depositor address: ${depositor}\n`);

  const sources = Object.values(DOMAINS).map((domain) => ({ domain, depositor }));
  const body = { token: "USDC", sources };

  // Fetch confirmed balances and pending deposits in parallel
  const [balancesRes, depositsRes] = await Promise.all([
    fetch(`${GATEWAY_API_BASE}/v1/balances`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
    fetch(`${GATEWAY_API_BASE}/v1/deposits`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  ]);

  const [balancesData, depositsData] = await Promise.all([
    balancesRes.json() as Promise<{ token: string; balances: BalanceEntry[] }>,
    depositsRes.json() as Promise<{ token: string; deposits: DepositEntry[] }>,
  ]);

  // --- Confirmed Balances ---
  console.log("=== Confirmed Balances (/v1/balances) ===");
  let confirmedTotal = 0;
  for (const entry of balancesData.balances) {
    const chain = DOMAIN_TO_CHAIN[entry.domain] ?? `Domain ${entry.domain}`;
    const amount = parseFloat(entry.balance);
    if (amount > 0) {
      console.log(`  ${chain}: ${amount.toFixed(6)} USDC`);
    }
    confirmedTotal += amount;
  }
  console.log(`  Total confirmed: ${confirmedTotal.toFixed(6)} USDC`);

  // --- Pending Deposits ---
  console.log("\n=== Pending Deposits (/v1/deposits) ===");
  const pending = depositsData.deposits ?? [];

  if (pending.length === 0) {
    console.log("  No pending deposits.");
  } else {
    for (const entry of pending) {
      const chain = DOMAIN_TO_CHAIN[entry.domain] ?? `Domain ${entry.domain}`;
      // amount is in base units (6 decimals for USDC)
      const amount = Number(entry.amount) / 1_000_000;
      console.log(
        `  ${chain}: ${amount.toFixed(6)} USDC [${entry.status}]` +
          `\n    tx: ${entry.transactionHash}` +
          `\n    block: ${entry.blockHeight} @ ${entry.blockTimestamp}`,
      );
    }
    const pendingTotal = pending.reduce(
      (sum, e) => sum + Number(e.amount) / 1_000_000,
      0,
    );
    console.log(`  Total pending: ${pendingTotal.toFixed(6)} USDC`);
  }

  console.log(
    `\nGrand total (confirmed + pending): ${(confirmedTotal + pending.reduce((s, e) => s + Number(e.amount) / 1_000_000, 0)).toFixed(6)} USDC`,
  );
}

main().catch((error) => {
  console.error("\nError:", error);
  process.exit(1);
});
