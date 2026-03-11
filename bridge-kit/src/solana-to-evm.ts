// Import Bridge Kit and its dependencies
import "dotenv/config";
import { BridgeKit } from "@circle-fin/bridge-kit";
import { createAdapterFromPrivateKey as createViemAdapter } from "@circle-fin/adapter-viem-v2";
import { createAdapterFromPrivateKey as createSolanaAdapter} from "@circle-fin/adapter-solana";
import { inspect } from "util";

// Initialize the SDK
const kit = new BridgeKit();

const bridgeUSDC = async (): Promise<void> => {
  try {
    // Initialize the adapter which lets you transfer tokens from your wallet on any EVM-compatible chain
    const sourceAdapter = createSolanaAdapter({
      privateKey: process.env.SOLANA_PRIVATE_KEY as string,
    });

    const destinationAdapter = createViemAdapter({
      privateKey: process.env.EVM_PRIVATE_KEY as string,
    });

    console.log("---------------Starting Bridging---------------");

    // Use the same adapter for the source and destination blockchains
    const result = await kit.bridge({
      from: { adapter: sourceAdapter, chain: "Solana_Devnet" },
      to: { adapter: destinationAdapter, chain: "Base_Sepolia" },
      amount: "0.1",
    });

    console.log("RESULT", inspect(result, false, null, true));
  } catch (err) {
    console.log("ERROR", inspect(err, false, null, true));
  }
};

void bridgeUSDC();
