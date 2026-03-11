import { WagmiProvider, createConfig, http } from "wagmi";
import {
  sepolia,
  baseSepolia,
  avalancheFuji,
  arcTestnet,
  hyperliquidEvmTestnet,
  seiTestnet,
  sonicTestnet,
  worldchainSepolia,
} from "wagmi/chains";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { injected } from "wagmi/connectors";

const queryClient = new QueryClient();

export const wagmiConfig = createConfig({
  chains: [
    sepolia,
    baseSepolia,
    avalancheFuji,
    arcTestnet,
    hyperliquidEvmTestnet,
    seiTestnet,
    sonicTestnet,
    worldchainSepolia,
  ],
  connectors: [injected()],
  transports: {
    [sepolia.id]: http(),
    [baseSepolia.id]: http(),
    [avalancheFuji.id]: http(),
    [arcTestnet.id]: http(),
    [hyperliquidEvmTestnet.id]: http(),
    [seiTestnet.id]: http(),
    [sonicTestnet.id]: http(),
    [worldchainSepolia.id]: http(),
  },
});

export function EvmProvider({ children }: { children: React.ReactNode }) {
  return (
    <WagmiProvider config={wagmiConfig}>
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    </WagmiProvider>
  );
}
