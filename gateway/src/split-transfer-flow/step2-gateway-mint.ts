import {
  createPublicClient,
  createWalletClient,
  getContract,
  http,
  formatUnits,
} from "viem";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  account,
  chainConfigs,
  GATEWAY_MINTER_ADDRESS,
  type ChainKey,
} from "../config.js";
import { logAllBalances } from "./balance-utils.js";

// ── Constants ───────────────────────────────────────────────────────
const DESTINATION_CHAIN: ChainKey = "sepolia";
const TRANSFER_VALUE = 1_000000n; // 1 USDC (6 decimals)

const __dirname = dirname(fileURLToPath(import.meta.url));
const RESULT_FILE = resolve(__dirname, "transfer-result.txt");

// ── Gateway Minter ABI ──────────────────────────────────────────────
const gatewayMinterAbi = [
  {
    type: "function",
    name: "gatewayMint",
    inputs: [
      { name: "attestationPayload", type: "bytes" },
      { name: "signature", type: "bytes" },
    ],
    outputs: [],
    stateMutability: "nonpayable",
  },
] as const;

// ── Main ────────────────────────────────────────────────────────────

async function main() {
  console.log(`Using account: ${account.address}`);

  // [1] Read the transfer result from step 1
  console.log(`\nReading transfer result from: ${RESULT_FILE}`);
  let resultJson: any;
  try {
    const raw = readFileSync(RESULT_FILE, "utf-8");
    resultJson = JSON.parse(raw);
  } catch (err) {
    throw new Error(
      `Failed to read ${RESULT_FILE}. Make sure you run step1 first.\n${(err as Error).message}`,
    );
  }

  console.log("Transfer result loaded:", JSON.stringify(resultJson, null, 2));

  const attestation = resultJson?.attestation;
  const operatorSig = resultJson?.signature;

  if (!attestation || !operatorSig) {
    throw new Error(
      "Missing 'attestation' or 'signature' in the transfer result JSON.",
    );
  }

  // ── BEFORE balances ──
  await logAllBalances("BEFORE gatewayMint");

  // [2] Mint on destination chain
  const destConfig = chainConfigs[DESTINATION_CHAIN];

  const destClient = createPublicClient({
    chain: destConfig.chain,
    transport: http(),
  });

  const walletClient = createWalletClient({
    account,
    chain: destConfig.chain,
    transport: http(),
  });

  const destinationGatewayMinterContract = getContract({
    address: GATEWAY_MINTER_ADDRESS,
    abi: gatewayMinterAbi,
    client: { public: destClient, wallet: walletClient },
  });

  console.log(`\nMinting funds on ${destConfig.chain.name}...`);
  const mintTx = await destinationGatewayMinterContract.write.gatewayMint(
    [attestation, operatorSig],
    { account },
  );

  console.log(`Mint tx submitted: ${mintTx}`);
  console.log("Waiting for receipt...");
  await destClient.waitForTransactionReceipt({ hash: mintTx });

  console.log(`Minted ${formatUnits(TRANSFER_VALUE, 6)} USDC`);
  console.log(`Mint transaction hash (${DESTINATION_CHAIN}):`, mintTx);

  // ── AFTER balances ──
  await logAllBalances("AFTER gatewayMint");
}

main().catch((error) => {
  console.error("\nError:", error);
  process.exit(1);
});
