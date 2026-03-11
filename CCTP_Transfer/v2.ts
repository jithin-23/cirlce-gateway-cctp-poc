import { config } from "dotenv";
import { ThirdwebSDK } from "@thirdweb-dev/sdk";
import { ethers } from "ethers";
import { Networks } from "./const/chains";

config();

// ============================================================================
// Configuration
// ============================================================================

const CONFIG = {
  privateKey: process.env.PRIVATE_KEY as string,
  secretKey: process.env.SECRET_KEY as string,
  amountToTransfer: 1, // USDC amount
  sourceChain: "sepolia",
  destinationChain: "base-sepolia",
  api: {
    baseUrl: "https://iris-api-sandbox.circle.com/v2",
    maxAttempts: 30,
    retryDelayMs: 2000,
  },
  cctp: {
    destinationCaller: ethers.constants.HashZero, // Allow anyone to receive
    minFinalityThreshold: 1000, // 1000 = Fast Transfer (confirmed), 2000 = Standard Transfer (finalized)
  },
} as const;

// ============================================================================
// Logging Utilities
// ============================================================================

const logger = {
  section: (title: string) => {
    console.log("\n" + "=".repeat(60));
    console.log(`  ${title}`);
    console.log("=".repeat(60));
  },

  step: (stepNumber: number, message: string) => {
    console.log(`\n[STEP ${stepNumber}] ${message}`);
  },

  info: (message: string, data?: any) => {
    if (data !== undefined) {
      console.log(`ℹ️  ${message}`, data);
    } else {
      console.log(`ℹ️  ${message}`);
    }
  },

  success: (message: string, txHash?: string) => {
    if (txHash) {
      console.log(`✅ ${message}`);
      console.log(`   Transaction Hash: ${txHash}`);
    } else {
      console.log(`✅ ${message}`);
    }
  },

  progress: (attempt: number, maxAttempts: number, status: string) => {
    console.log(`⏳ Attempt ${attempt}/${maxAttempts}: ${status}`);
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
  logger.info("Calculating transfer fee...");

  const feeUrl = `${CONFIG.api.baseUrl}/burn/USDC/fees/${sourceDomain}/${destinationDomain}`;
  const feeResponse = await fetch(feeUrl);
  const feeData = await feeResponse.json();

  const feeInBips =
    feeData.find((f: any) => f.finalityThreshold === finalityThreshold)
      ?.minimumFee || 0;
  const maxFee = Math.ceil((feeInBips * amount) / 10000);

  logger.info(`Fee calculated: ${maxFee / 10 ** 6} USDC (${feeInBips} bips)`);

  return maxFee;
}

// ============================================================================
// Attestation Fetching
// ============================================================================

async function fetchAttestation(
  txHash: string,
  domainId: number
): Promise<{ message: string; attestation: string }> {
  logger.info(`Fetching attestation for transaction: ${txHash}`);

  let attempts = 0;

  while (attempts < CONFIG.api.maxAttempts) {
    attempts++;

    try {
      const response = await fetch(
        `${CONFIG.api.baseUrl}/messages/${domainId}?transactionHash=${txHash}`
      );

      if (!response.ok) {
        logger.progress(
          attempts,
          CONFIG.api.maxAttempts,
          `API returned status ${response.status}`
        );
        await new Promise((r) => setTimeout(r, CONFIG.api.retryDelayMs));
        continue;
      }

      const attestationResponse = await response.json();

      // Check if we have a valid response with messages
      if (
        attestationResponse.error ||
        !attestationResponse.messages ||
        attestationResponse.messages.length === 0
      ) {
        logger.progress(
          attempts,
          CONFIG.api.maxAttempts,
          "No messages found or error received"
        );
        await new Promise((r) => setTimeout(r, CONFIG.api.retryDelayMs));
        continue;
      }

      // Check if attestation is still pending
      if (attestationResponse.messages[0]?.attestation === "PENDING") {
        logger.progress(
          attempts,
          CONFIG.api.maxAttempts,
          "Attestation pending..."
        );
        await new Promise((r) => setTimeout(r, CONFIG.api.retryDelayMs));
        continue;
      }

      // Valid attestation received
      logger.success("Attestation received");
      logger.info(`Message: ${attestationResponse.messages[0].message}`);
      logger.info(`Signature: ${attestationResponse.messages[0].attestation}`);

      return attestationResponse.messages[0];
    } catch (error) {
      logger.error(`Attempt ${attempts} failed`, error);
      await new Promise((r) => setTimeout(r, CONFIG.api.retryDelayMs));
    }
  }

  throw new Error(
    `Failed to fetch attestation after ${CONFIG.api.maxAttempts} attempts`
  );
}

// ============================================================================
// Main Transfer Logic
// ============================================================================

async function main() {
  try {
    // ------------------------------------------------------------------------
    // Initialization
    // ------------------------------------------------------------------------
    logger.section("Circle CCTP V2 Cross-Chain USDC Transfer");

    const sourceChainObject = Networks[CONFIG.sourceChain];
    const destinationChainObject = Networks[CONFIG.destinationChain];

    logger.info(`Source Chain: ${sourceChainObject.name}`);
    logger.info(`Destination Chain: ${destinationChainObject.name}`);
    logger.info(`Transfer Amount: ${CONFIG.amountToTransfer} USDC`);
    logger.info(
      `Finality Threshold: ${CONFIG.cctp.minFinalityThreshold} (${
        CONFIG.cctp.minFinalityThreshold === 1000
          ? "Fast Transfer"
          : "Standard Transfer"
      })`
    );

    // Initialize SDKs
    const sourceChainSDK = ThirdwebSDK.fromPrivateKey(
      CONFIG.privateKey,
      sourceChainObject.network,
      { secretKey: CONFIG.secretKey }
    );

    const destinationChainSDK = ThirdwebSDK.fromPrivateKey(
      CONFIG.privateKey,
      destinationChainObject.network,
      { secretKey: CONFIG.secretKey }
    );

    const walletAddress = await sourceChainSDK.wallet.getAddress();
    logger.info(`Wallet Address: ${walletAddress}\n`);

    // Contract addresses
    const TOKEN_MESSENGER_CONTRACT =
      sourceChainObject.v2.tokenMessengerContract;
    const USDC_CONTRACT = sourceChainObject.v2.usdcContract;
    const MESSAGE_TRANSMITTER_CONTRACT =
      destinationChainObject.v2.messageTransmitterContract;
    const DESTINATION_DOMAIN = destinationChainObject.domain;

    // Initialize contracts
    const tokenMessengerContract = await sourceChainSDK.getContract(
      TOKEN_MESSENGER_CONTRACT
    );
    const usdcContract = await sourceChainSDK.getContract(USDC_CONTRACT);
    const messageTransmitterContract = await destinationChainSDK.getContract(
      MESSAGE_TRANSMITTER_CONTRACT
    );

    // Prepare transfer parameters
    const destinationAddressInBytes32 = ethers.utils.defaultAbiCoder.encode(
      ["address"],
      [walletAddress]
    );
    const amount = CONFIG.amountToTransfer * 10 ** 6; // USDC has 6 decimals

    // ------------------------------------------------------------------------
    // Step 1: Approve USDC Transfer
    // ------------------------------------------------------------------------
    logger.step(1, "Approve USDC Transfer");
    logger.info(`Approving ${CONFIG.amountToTransfer} USDC...`);

    const approveTx = await usdcContract.call("approve", [
      TOKEN_MESSENGER_CONTRACT,
      amount,
    ]);

    logger.success(
      "USDC approved for Token Messenger",
      approveTx.receipt.transactionHash
    );

    // ------------------------------------------------------------------------
    // Step 2: Calculate Transfer Fee
    // ------------------------------------------------------------------------
    logger.step(2, "Calculate Transfer Fee");

    const maxFee = await calculateTransferFee(
      amount,
      sourceChainObject.domain,
      destinationChainObject.domain,
      CONFIG.cctp.minFinalityThreshold
    );

    // ------------------------------------------------------------------------
    // Step 3: Burn USDC on Source Chain
    // ------------------------------------------------------------------------
    logger.step(3, "Burn USDC on Source Chain");
    logger.info("Calling depositForBurn on Token Messenger...");

    const burnTx = await tokenMessengerContract.call("depositForBurn", [
      amount,
      DESTINATION_DOMAIN,
      destinationAddressInBytes32,
      USDC_CONTRACT,
      CONFIG.cctp.destinationCaller,
      maxFee,
      CONFIG.cctp.minFinalityThreshold,
    ]);

    const burnTxHash = burnTx.receipt.transactionHash;
    logger.success("USDC burned successfully", burnTxHash);

    // ------------------------------------------------------------------------
    // Step 4: Fetch Attestation
    // ------------------------------------------------------------------------
    logger.step(4, "Fetch Attestation from Circle API");

    const attestationData = await fetchAttestation(
      burnTxHash,
      sourceChainObject.domain
    );

    // ------------------------------------------------------------------------
    // Step 5: Receive USDC on Destination Chain
    // ------------------------------------------------------------------------

    
    logger.step(5, "Receive USDC on Destination Chain");
    logger.info("Calling receiveMessage on Message Transmitter...");

    const receiveTx = await messageTransmitterContract.call("receiveMessage", [
      attestationData.message,
      attestationData.attestation,
    ]);

    logger.success(
      "USDC received on destination chain",
      receiveTx.receipt.transactionHash
    );

    // ------------------------------------------------------------------------
    // Completion
    // ------------------------------------------------------------------------
    logger.section("Transfer Completed Successfully");
    logger.info(`${CONFIG.amountToTransfer} USDC transferred from ${sourceChainObject.name} to ${destinationChainObject.name}`);


    
  } catch (error) {
    logger.error("Transfer failed", error);
    throw error;
  }
}

// ============================================================================
// Execute
// ============================================================================

// Suppress thirdweb SDK warnings
console.warn = function () {};

main().catch((error) => {
  console.error("\n" + "=".repeat(60));
  console.error("FATAL ERROR");
  console.error("=".repeat(60));
  console.error(error);
  process.exit(1);
});
