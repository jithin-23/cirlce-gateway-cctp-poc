import { config } from "dotenv";
import { ThirdwebSDK } from "@thirdweb-dev/sdk";
import { ethers } from "ethers";
import { Networks } from "../const/chains";
import * as fs from "fs";
import * as path from "path";

config();

// ============================================================================
// Configuration
// ============================================================================

const CONFIG = {
  privateKey: process.env.PRIVATE_KEY as string,
  secretKey: process.env.SECRET_KEY as string,
  amountToTransfer: 0.1, // USDC amount per transfer
  sourceChain: "base-sepolia",
  destinationChain: "sepolia",
  api: {
    baseUrl: "https://iris-api-sandbox.circle.com/v2",
    maxAttempts: 100, // Increased for slow transfers
    retryDelayMs: 3000, // 3 seconds between retries
  },
  transfers: {
    fastCount: 0, // Number of fast transfers (finality threshold 1000)
    slowCount: 1, // Number of slow transfers (finality threshold 2000)
  },
  outputFile: "./attestations2.json",
} as const;

// ============================================================================
// Types
// ============================================================================

type AttestationData = {
  transferId: number;
  transferType: "fast" | "slow";
  finalityThreshold: number;
  burnTxHash: string;
  amount: number;
  sourceChain: string;
  destinationChain: string;
  sourceDomain: number;
  destinationDomain: number;
  message: string;
  attestation: string;
  timestamp: string;
  metadata: {
    walletAddress: string;
    destinationAddressInBytes32: string;
    fee: number;
  };
};

type AttestationCollection = {
  totalTransfers: number;
  fastTransfers: AttestationData[];
  slowTransfers: AttestationData[];
  createdAt: string;
};

// ============================================================================
// Logging Utilities
// ============================================================================

const logger = {
  section: (title: string) => {
    console.log("\n" + "=".repeat(70));
    console.log(`  ${title}`);
    console.log("=".repeat(70));
  },

  transfer: (current: number, total: number, type: string) => {
    console.log(
      `\n${"#".repeat(70)}\n# Transfer ${current}/${total} - ${type.toUpperCase()}\n${"#".repeat(70)}`
    );
  },

  step: (message: string) => {
    console.log(`\n📍 ${message}`);
  },

  info: (message: string, data?: any) => {
    if (data !== undefined) {
      console.log(`ℹ️  ${message}:`, data);
    } else {
      console.log(`ℹ️  ${message}`);
    }
  },

  success: (message: string, txHash?: string) => {
    if (txHash) {
      console.log(`✅ ${message}`);
      console.log(`   TX: ${txHash}`);
    } else {
      console.log(`✅ ${message}`);
    }
  },

  progress: (attempt: number, maxAttempts: number, status: string) => {
    const percentage = Math.round((attempt / maxAttempts) * 100);
    console.log(`⏳ [${percentage}%] Attempt ${attempt}/${maxAttempts}: ${status}`);
  },

  warning: (message: string) => {
    console.log(`⚠️  ${message}`);
  },

  error: (message: string, error?: any) => {
    console.error(`❌ ${message}`);
    if (error) {
      console.error(`   Error:`, error);
    }
  },
};

// ============================================================================
// Fee Calculation
// ============================================================================

async function calculateTransferFee(
  amount: number,
  sourceDomain: number,
  destinationDomain: number,
  finalityThreshold: number
): Promise<number> {
  const feeUrl = `${CONFIG.api.baseUrl}/burn/USDC/fees/${sourceDomain}/${destinationDomain}`;
  const feeResponse = await fetch(feeUrl);
  const feeData = await feeResponse.json();

  const feeInBips =
    feeData.find((f: any) => f.finalityThreshold === finalityThreshold)
      ?.minimumFee || 0;
  const maxFee = Math.ceil((feeInBips * amount) / 10000);

  logger.info(
    `Fee: ${maxFee / 10 ** 6} USDC (${feeInBips} bips) for threshold ${finalityThreshold}`
  );

  return maxFee;
}

// ============================================================================
// Attestation Fetching
// ============================================================================

async function fetchAttestation(
  txHash: string,
  domainId: number,
  transferType: string
): Promise<{ message: string; attestation: string }> {
  logger.step(`Fetching ${transferType} attestation for: ${txHash}`);

  let attempts = 0;
  const startTime = Date.now();

  while (attempts < CONFIG.api.maxAttempts) {
    attempts++;
    const elapsedMinutes = ((Date.now() - startTime) / 60000).toFixed(1);

    try {
      const response = await fetch(
        `${CONFIG.api.baseUrl}/messages/${domainId}?transactionHash=${txHash}`
      );

      if (!response.ok) {
        logger.progress(
          attempts,
          CONFIG.api.maxAttempts,
          `API returned status ${response.status} (${elapsedMinutes}m elapsed)`
        );
        await new Promise((r) => setTimeout(r, CONFIG.api.retryDelayMs));
        continue;
      }

      const attestationResponse = await response.json();

      if (
        attestationResponse.error ||
        !attestationResponse.messages ||
        attestationResponse.messages.length === 0
      ) {
        logger.progress(
          attempts,
          CONFIG.api.maxAttempts,
          `No messages found (${elapsedMinutes}m elapsed)`
        );
        await new Promise((r) => setTimeout(r, CONFIG.api.retryDelayMs));
        continue;
      }

      if (attestationResponse.messages[0]?.attestation === "PENDING") {
        logger.progress(
          attempts,
          CONFIG.api.maxAttempts,
          `Still pending... (${elapsedMinutes}m elapsed)`
        );
        await new Promise((r) => setTimeout(r, CONFIG.api.retryDelayMs));
        continue;
      }

      logger.success(
        `Attestation received after ${attempts} attempts (${elapsedMinutes}m)`
      );
      return attestationResponse.messages[0];
    } catch (error) {
      logger.progress(
        attempts,
        CONFIG.api.maxAttempts,
        `Request failed (${elapsedMinutes}m elapsed)`
      );
      await new Promise((r) => setTimeout(r, CONFIG.api.retryDelayMs));
    }
  }

  throw new Error(
    `Failed to fetch attestation after ${CONFIG.api.maxAttempts} attempts`
  );
}

// ============================================================================
// Single Transfer Execution
// ============================================================================

async function executeTransfer(
  transferId: number,
  transferType: "fast" | "slow",
  sourceChainSDK: any,
  sourceChainObject: any,
  destinationChainObject: any,
  walletAddress: string
): Promise<AttestationData> {
  const finalityThreshold = transferType === "fast" ? 1000 : 2000;

  logger.transfer(
    transferId,
    CONFIG.transfers.fastCount + CONFIG.transfers.slowCount,
    `${transferType} Transfer (Threshold: ${finalityThreshold})`
  );

  // Contract addresses
  const TOKEN_MESSENGER_CONTRACT =
    sourceChainObject.v2.tokenMessengerContract;
  const USDC_CONTRACT = sourceChainObject.v2.usdcContract;
  const DESTINATION_DOMAIN = destinationChainObject.domain;

  // Initialize contracts
  const tokenMessengerContract = await sourceChainSDK.getContract(
    TOKEN_MESSENGER_CONTRACT
  );
  const usdcContract = await sourceChainSDK.getContract(USDC_CONTRACT);

  // Prepare transfer parameters
  const destinationAddressInBytes32 = ethers.utils.defaultAbiCoder.encode(
    ["address"],
    [walletAddress]
  );
  const amount = CONFIG.amountToTransfer * 10 ** 6;

  // Step 1: Approve USDC
  logger.step("Approving USDC Transfer");
  const approveTx = await usdcContract.call("approve", [
    TOKEN_MESSENGER_CONTRACT,
    amount,
  ]);
  logger.success("Approved", approveTx.receipt.transactionHash);

  // Step 2: Calculate Fee
  logger.step("Calculating Transfer Fee");
  const maxFee = await calculateTransferFee(
    amount,
    sourceChainObject.domain,
    destinationChainObject.domain,
    finalityThreshold
  );

  // Step 3: Burn USDC
  logger.step("Burning USDC (depositForBurn)");
  const burnTx = await tokenMessengerContract.call("depositForBurn", [
    amount,
    DESTINATION_DOMAIN,
    destinationAddressInBytes32,
    USDC_CONTRACT,
    ethers.constants.HashZero, // destinationCaller
    maxFee,
    finalityThreshold,
  ]);

  const burnTxHash = burnTx.receipt.transactionHash;
  logger.success("USDC Burned", burnTxHash);

  // Step 4: Fetch Attestation
  logger.step("Fetching Attestation");
  if (transferType === "slow") {
    logger.warning(
      "Slow transfer - This may take 10-20 minutes for finalization..."
    );
  }

  const attestationData = await fetchAttestation(
    burnTxHash,
    sourceChainObject.domain,
    transferType
  );

  // Prepare attestation record
  const record: AttestationData = {
    transferId,
    transferType,
    finalityThreshold,
    burnTxHash,
    amount: CONFIG.amountToTransfer,
    sourceChain: CONFIG.sourceChain,
    destinationChain: CONFIG.destinationChain,
    sourceDomain: sourceChainObject.domain,
    destinationDomain: destinationChainObject.domain,
    message: attestationData.message,
    attestation: attestationData.attestation,
    timestamp: new Date().toISOString(),
    metadata: {
      walletAddress,
      destinationAddressInBytes32,
      fee: maxFee / 10 ** 6,
    },
  };

  logger.success(`Transfer ${transferId} completed and stored!`);
  return record;
}

// ============================================================================
// Save Attestations to File
// ============================================================================

function saveAttestations(collection: AttestationCollection): void {
  const outputPath = path.resolve(CONFIG.outputFile);
  fs.writeFileSync(outputPath, JSON.stringify(collection, null, 2), "utf-8");
  logger.success(`Attestations saved to: ${outputPath}`);
  logger.info(`Total Fast Transfers: ${collection.fastTransfers.length}`);
  logger.info(`Total Slow Transfers: ${collection.slowTransfers.length}`);
}

// ============================================================================
// Main Function
// ============================================================================

async function main() {
  try {
    logger.section("CCTP Attestation Collection Tool");

    const sourceChainObject = Networks[CONFIG.sourceChain];
    const destinationChainObject = Networks[CONFIG.destinationChain];

    logger.info(`Source Chain: ${sourceChainObject.name}`);
    logger.info(`Destination Chain: ${destinationChainObject.name}`);
    logger.info(`Amount per Transfer: ${CONFIG.amountToTransfer} USDC`);
    logger.info(`Fast Transfers to collect: ${CONFIG.transfers.fastCount}`);
    logger.info(`Slow Transfers to collect: ${CONFIG.transfers.slowCount}`);

    // Initialize SDK
    const sourceChainSDK = ThirdwebSDK.fromPrivateKey(
      CONFIG.privateKey,
      sourceChainObject.network,
      { secretKey: CONFIG.secretKey }
    );

    const walletAddress = await sourceChainSDK.wallet.getAddress();
    logger.info(`Wallet Address: ${walletAddress}`);

    const collection: AttestationCollection = {
      totalTransfers: CONFIG.transfers.fastCount + CONFIG.transfers.slowCount,
      fastTransfers: [],
      slowTransfers: [],
      createdAt: new Date().toISOString(),
    };

    let transferId = 0;

    // Execute Fast Transfers
    logger.section(`Executing ${CONFIG.transfers.fastCount} Fast Transfers`);
    for (let i = 0; i < CONFIG.transfers.fastCount; i++) {
      transferId++;
      try {
        const attestation = await executeTransfer(
          transferId,
          "fast",
          sourceChainSDK,
          sourceChainObject,
          destinationChainObject,
          walletAddress
        );
        collection.fastTransfers.push(attestation);

        // Save after each successful transfer (backup)
        saveAttestations(collection);

        // Small delay between transfers
        if (i < CONFIG.transfers.fastCount - 1) {
          logger.info("Waiting 5 seconds before next transfer...");
          await new Promise((r) => setTimeout(r, 5000));
        }
      } catch (error) {
        logger.error(`Fast transfer ${transferId} failed`, error);
        // Continue with next transfer
      }
    }

    // Execute Slow Transfers
    logger.section(`Executing ${CONFIG.transfers.slowCount} Slow Transfers`);
    logger.warning(
      "Slow transfers require finalization - this will take significantly longer!"
    );

    for (let i = 0; i < CONFIG.transfers.slowCount; i++) {
      transferId++;
      try {
        const attestation = await executeTransfer(
          transferId,
          "slow",
          sourceChainSDK,
          sourceChainObject,
          destinationChainObject,
          walletAddress
        );
        collection.slowTransfers.push(attestation);

        // Save after each successful transfer (backup)
        saveAttestations(collection);

        // Small delay between transfers
        if (i < CONFIG.transfers.slowCount - 1) {
          logger.info("Waiting 5 seconds before next transfer...");
          await new Promise((r) => setTimeout(r, 5000));
        }
      } catch (error) {
        logger.error(`Slow transfer ${transferId} failed`, error);
        // Continue with next transfer
      }
    }

    // Final save
    logger.section("Collection Complete");
    saveAttestations(collection);

    logger.info("\n📊 Summary:");
    logger.info(
      `  ✅ Fast Transfers Collected: ${collection.fastTransfers.length}/${CONFIG.transfers.fastCount}`
    );
    logger.info(
      `  ✅ Slow Transfers Collected: ${collection.slowTransfers.length}/${CONFIG.transfers.slowCount}`
    );
    logger.info(`  📁 Output File: ${CONFIG.outputFile}`);
  } catch (error) {
    logger.error("Fatal error in main", error);
    throw error;
  }
}

// ============================================================================
// Execute
// ============================================================================

console.warn = function () {}; // Suppress thirdweb warnings

main().catch((error) => {
  console.error("\n" + "=".repeat(70));
  console.error("FATAL ERROR");
  console.error("=".repeat(70));
  console.error(error);
});
