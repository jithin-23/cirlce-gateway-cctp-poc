import { pad, zeroAddress, maxUint256, type Hex } from "viem";
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { inspect } from "node:util";
import {
  account,
  chainConfigs,
  GATEWAY_WALLET_ADDRESS,
  GATEWAY_MINTER_ADDRESS,
  type ChainKey,
} from "../config.js";
import { logAllBalances } from "./balance-utils.js";

// ── Constants ───────────────────────────────────────────────────────
const DESTINATION_CHAIN: ChainKey = "arcTestnet";
const MAX_FEE = 2_010000n;
const GATEWAY_API_BASE = "https://gateway-api-testnet.circle.com";

const __dirname = dirname(fileURLToPath(import.meta.url));
const RESULT_FILE = resolve(__dirname, "transfer-result.txt");

// Hardcoded burn intents: Ethereum (sepolia) → 1 USDC, Base Sepolia → 2 USDC
const BURN_INTENT_CONFIGS: { sourceChain: ChainKey; value: bigint }[] = [
  { sourceChain: "sepolia", value: 1_000000n }, // 1 USDC from Ethereum Sepolia
  { sourceChain: "baseSepolia", value: 2_000000n }, // 2 USDC from Base Sepolia
];

// ── Types ───────────────────────────────────────────────────────────
interface EstimateRequest {
  spec: {
    version: number;
    sourceDomain: number;
    destinationDomain: number;
    sourceContract: string;
    destinationContract: string;
    sourceToken: string;
    destinationToken: string;
    sourceDepositor: string;
    destinationRecipient: string;
    sourceSigner: string;
    destinationCaller: string;
    value: string;
    salt: string;
    hookData: string;
  };
  maxBlockHeight?: string;
  maxFee?: string;
}

interface EstimateResponse {
  burnIntent: {
    maxBlockHeight: string;
    maxFee: string;
    spec: EstimateRequest["spec"];
  };
}

// ── EIP-712 Domain & Types ──────────────────────────────────────────
const domain = { name: "GatewayWallet", version: "1" };

const EIP712Domain = [
  { name: "name", type: "string" },
  { name: "version", type: "string" },
] as const;

const TransferSpec = [
  { name: "version", type: "uint32" },
  { name: "sourceDomain", type: "uint32" },
  { name: "destinationDomain", type: "uint32" },
  { name: "sourceContract", type: "bytes32" },
  { name: "destinationContract", type: "bytes32" },
  { name: "sourceToken", type: "bytes32" },
  { name: "destinationToken", type: "bytes32" },
  { name: "sourceDepositor", type: "bytes32" },
  { name: "destinationRecipient", type: "bytes32" },
  { name: "sourceSigner", type: "bytes32" },
  { name: "destinationCaller", type: "bytes32" },
  { name: "value", type: "uint256" },
  { name: "salt", type: "bytes32" },
  { name: "hookData", type: "bytes" },
] as const;

const BurnIntent = [
  { name: "maxBlockHeight", type: "uint256" },
  { name: "maxFee", type: "uint256" },
  { name: "spec", type: "TransferSpec" },
] as const;

// ── Helpers ─────────────────────────────────────────────────────────

function addressToBytes32(address: string): Hex {
  return pad(address.toLowerCase() as Hex, { size: 32 });
}

function createBurnIntent(params: {
  sourceChain: ChainKey;
  depositorAddress: string;
  recipientAddress?: string;
  value: bigint;
}) {
  const {
    sourceChain,
    depositorAddress,
    recipientAddress = depositorAddress,
    value,
  } = params;
  const sourceConfig = chainConfigs[sourceChain];
  const destConfig = chainConfigs[DESTINATION_CHAIN];

  return {
    maxBlockHeight: maxUint256,
    maxFee: MAX_FEE,
    spec: {
      version: 1,
      sourceDomain: sourceConfig.domainId,
      destinationDomain: destConfig.domainId,
      sourceContract: GATEWAY_WALLET_ADDRESS,
      destinationContract: GATEWAY_MINTER_ADDRESS,
      sourceToken: sourceConfig.usdcAddress,
      destinationToken: destConfig.usdcAddress,
      sourceDepositor: depositorAddress,
      destinationRecipient: recipientAddress,
      sourceSigner: depositorAddress,
      destinationCaller: zeroAddress,
      value,
      salt: ("0x" + randomBytes(32).toString("hex")) as Hex,
      hookData: "0x" as Hex,
    },
  };
}

async function estimateTransfer(
  intents: ReturnType<typeof createBurnIntent>[],
): Promise<EstimateResponse[]> {
  const body: EstimateRequest[] = intents.map((intent) => ({
    spec: {
      version: intent.spec.version,
      sourceDomain: intent.spec.sourceDomain,
      destinationDomain: intent.spec.destinationDomain,
      sourceContract: addressToBytes32(intent.spec.sourceContract),
      destinationContract: addressToBytes32(intent.spec.destinationContract),
      sourceToken: addressToBytes32(intent.spec.sourceToken),
      destinationToken: addressToBytes32(intent.spec.destinationToken),
      sourceDepositor: addressToBytes32(intent.spec.sourceDepositor),
      destinationRecipient: addressToBytes32(intent.spec.destinationRecipient),
      sourceSigner: addressToBytes32(intent.spec.sourceSigner),
      destinationCaller: addressToBytes32(intent.spec.destinationCaller),
      value: intent.spec.value.toString(),
      salt: intent.spec.salt,
      hookData: intent.spec.hookData,
    },
  }));

  console.log("\nEstimate request body\n", body);

  const response = await fetch(`${GATEWAY_API_BASE}/v1/estimate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Gateway estimate API error: ${response.status} ${text}`);
  }

  return (await response.json()) as EstimateResponse[];
}

function burnIntentTypedData(burnIntent: ReturnType<typeof createBurnIntent>) {
  return {
    types: { EIP712Domain, TransferSpec, BurnIntent },
    domain,
    primaryType: "BurnIntent" as const,
    message: {
      ...burnIntent,
      spec: {
        ...burnIntent.spec,
        sourceContract: addressToBytes32(burnIntent.spec.sourceContract),
        destinationContract: addressToBytes32(
          burnIntent.spec.destinationContract,
        ),
        sourceToken: addressToBytes32(burnIntent.spec.sourceToken),
        destinationToken: addressToBytes32(burnIntent.spec.destinationToken),
        sourceDepositor: addressToBytes32(burnIntent.spec.sourceDepositor),
        destinationRecipient: addressToBytes32(
          burnIntent.spec.destinationRecipient,
        ),
        sourceSigner: addressToBytes32(burnIntent.spec.sourceSigner),
        destinationCaller: addressToBytes32(burnIntent.spec.destinationCaller),
      },
    },
  };
}

// ── Main ────────────────────────────────────────────────────────────

async function main() {
  console.log(`Using account: ${account.address}`);
  console.log(`Destination chain: ${DESTINATION_CHAIN}`);
  console.log(
    `Burn intents: ${BURN_INTENT_CONFIGS.map((c) => `${c.sourceChain} (${Number(c.value) / 1e6} USDC)`).join(", ")}`,
  );

  // ── BEFORE balances ──
  await logAllBalances("BEFORE /transfer API");

  // [1] Create and sign burn intents for each source chain
  const requests = [];

  for (const { sourceChain, value } of BURN_INTENT_CONFIGS) {
    console.log(
      `\nCreating burn intent from ${sourceChain} → ${DESTINATION_CHAIN} for ${Number(value) / 1e6} USDC...`,
    );

    const intent = createBurnIntent({
      sourceChain,
      depositorAddress: account.address,
      value,
    });

    // [1a] Estimate fees
    console.log(`  Estimating fees for ${sourceChain}...`);
    const [estimate] = await estimateTransfer([intent]);
    console.log("\nEstimate response:\n", inspect(estimate, { depth: null }));

    const estimatedFee = estimate.burnIntent.maxFee;
    const estimatedBlockHeight = estimate.burnIntent.maxBlockHeight;
    console.log(`  Estimated maxFee: ${estimatedFee}`);
    console.log(`  Estimated maxBlockHeight: ${estimatedBlockHeight}`);

    // Apply estimate values back to the intent before signing
    intent.maxFee = BigInt(estimatedFee);
    intent.maxBlockHeight = BigInt(estimatedBlockHeight);

    const typedData = burnIntentTypedData(intent);
    const signature = await account.signTypedData(typedData);

    requests.push({ burnIntent: typedData.message, signature });
  }
  console.log("\nSigned burn intents.");

  // [2] Call the /transfer API
  console.log("\nCalling /v1/transfer ...");
  const response = await fetch(`${GATEWAY_API_BASE}/v1/transfer`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(requests, (_key, value) =>
      typeof value === "bigint" ? value.toString() : value,
    ),
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Gateway /transfer API error: ${response.status} ${text}`);
  }

  const transferResult = await response.json();
  console.log("\nTransfer result:", JSON.stringify(transferResult, null, 2));

  // Save the result to file
  writeFileSync(RESULT_FILE, JSON.stringify(transferResult, null, 2), "utf-8");
  console.log(`\nTransfer result saved to: ${RESULT_FILE}`);

  // ── AFTER balances ──
  await logAllBalances("AFTER /transfer API");
}

main().catch((error) => {
  console.error("\nError:", error);
  process.exit(1);
});
