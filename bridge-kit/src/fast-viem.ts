// Import Bridge Kit and its dependencies
import "dotenv/config";
import { BridgeKit, BridgeParams } from "@circle-fin/bridge-kit";
import { createAdapterFromPrivateKey } from "@circle-fin/adapter-viem-v2";
import { inspect } from "util";
import { createPublicClient, http } from "viem";

// Initialize the SDK
const kit = new BridgeKit();

const bridgeUSDC = async (): Promise<void> => {
  try {
    // Initialize the adapter which lets you transfer tokens from your wallet on any EVM-compatible chain
    const sourceAdapter = createAdapterFromPrivateKey({
      privateKey: process.env.EVM_PRIVATE_KEY as string,
      // Replace the default connection
      getPublicClient: ({ chain }) =>
        createPublicClient({
          chain,
          // Use an Alchemy connection
          transport: http(process.env.ETHEREUM_SEPOLIA_RPC, {
            retryCount: 3,
            timeout: 10000,
          }),
        }),
      // getWalletClient: ({ chain }) =>
      //   createWalletClient({
      //     chain,
      //     account: privateKeyToAccount(process.env.EVM_PRIVATE_KEY as `0x{string}`),
      //     transport: http(process.env.ETHEREUM_SEPOLIA_RPC)
      //   })
    });

    const destinationAdapter = createAdapterFromPrivateKey({
      privateKey: process.env.EVM_PRIVATE_KEY as string,
    });

    console.log("---------------Starting Bridging---------------");

    const bridgeParams: BridgeParams = {
      from: { adapter: sourceAdapter, chain: "Polygon_Amoy_Testnet" },
      to: { adapter: destinationAdapter, chain: "Arc_Testnet" },
      amount: "1",
    }

    const estimate = await kit.estimate(bridgeParams);
    console.log("ESTIMATE", inspect(estimate, false, null, true));

    // Use the same adapter for the source and destination blockchains
    const result = await kit.bridge(bridgeParams);

    console.log("RESULT", inspect(result, false, null, true));
  } catch (err) {
    console.log("ERROR", inspect(err, false, null, true));
  }
};

void bridgeUSDC();
