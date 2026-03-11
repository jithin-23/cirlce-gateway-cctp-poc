// Import Bridge Kit and its dependencies
import "dotenv/config";
import { BridgeKit } from "@circle-fin/bridge-kit";
import { inspect } from "util";
import { createPublicClient, http } from "viem";
import { createAdapterFromPrivateKey } from "@circle-fin/adapter-ethers-v6";
import { JsonRpcProvider } from "ethers";

// Initialize the SDK
const kit = new BridgeKit();

const bridgeUSDC = async (): Promise<void> => {
  try {

    const sourceAdapter = createAdapterFromPrivateKey({
      privateKey: process.env.EVM_PRIVATE_KEY as string,
      getProvider: ({ chain }) =>
        new JsonRpcProvider(
          process.env.ETHEREUM_SEPOLIA_RPC,
        ),
    });

    const destinationAdapter = createAdapterFromPrivateKey({
      privateKey: process.env.EVM_PRIVATE_KEY as string,
    });

    console.log("---------------Starting Bridging---------------");

    // Use the same adapter for the source and destination blockchains
    const result = await kit.bridge({
      from: { adapter: sourceAdapter, chain: "Ethereum_Sepolia" },
      to: { adapter: destinationAdapter, chain: "Base_Sepolia" },
      amount: "0.1",
    });

    console.log("RESULT", inspect(result, false, null, true));
  } catch (err) {
    console.log("ERROR", inspect(err, false, null, true));
  }
};

void bridgeUSDC();
