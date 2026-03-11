import { useAccount, useConnect, useDisconnect } from "wagmi";

import { WalletMultiButton } from "@solana/wallet-adapter-react-ui";

export function WalletConnectors() {
  const { address: evmAddress, isConnected: isEvmConnected } = useAccount();
  const { connect, connectors } = useConnect();
  const { disconnect } = useDisconnect();

  const injectedConnector = connectors.find(
    (c) => c.id === "injected" || c.id === "metaMask",
  );

  return (
    <div
      style={{
        display: "flex",
        gap: "16px",
        flexWrap: "wrap",
        marginBottom: "24px",
      }}
    >
      {/* EVM Wallet (MetaMask) */}
      <div
        className="card"
        style={{ flex: 1, minWidth: "250px", padding: "20px" }}
      >
        <h3
          style={{
            fontSize: "16px",
            marginBottom: "16px",
            color: "var(--text-muted)",
          }}
        >
          EVM Wallet
        </h3>
        {isEvmConnected ? (
          <div
            style={{ display: "flex", flexDirection: "column", gap: "12px" }}
          >
            <div
              style={{
                fontSize: "14px",
                wordBreak: "break-all",
                background: "rgba(255,255,255,0.05)",
                padding: "12px",
                borderRadius: "8px",
              }}
            >
              {evmAddress}
            </div>
            <button
              className="btn btn-secondary"
              onClick={() => disconnect()}
              style={{ padding: "10px", fontSize: "14px" }}
            >
              Disconnect EVM
            </button>
          </div>
        ) : (
          <button
            className="btn"
            onClick={() =>
              injectedConnector && connect({ connector: injectedConnector })
            }
            disabled={!injectedConnector}
            style={{ width: "100%" }}
          >
            Connect MetaMask
          </button>
        )}
      </div>

      {/* Solana Wallet */}
      <div
        className="card"
        style={{ flex: 1, minWidth: "250px", padding: "20px" }}
      >
        <h3
          style={{
            fontSize: "16px",
            marginBottom: "16px",
            color: "var(--text-muted)",
          }}
        >
          Solana Wallet
        </h3>
        <WalletMultiButton />
      </div>
    </div>
  );
}
