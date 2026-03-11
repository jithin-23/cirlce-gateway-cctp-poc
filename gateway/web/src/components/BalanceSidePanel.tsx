import { useQuery } from "@tanstack/react-query";
import { useAccount } from "wagmi";
import { useWallet } from "@solana/wallet-adapter-react";

import { DOMAINS, chainConfigs, SOLANA_DOMAIN } from "../config/chains";
import { RefreshCcw, Wallet } from "lucide-react";

function truncate(address: string, chars = 4): string {
  if (address.length <= chars * 2 + 3) return address;
  return `${address.slice(0, chars)}...${address.slice(-chars)}`;
}

export function BalanceSidePanel() {
  const { address: evmAddress } = useAccount();
  const { publicKey: solPublicKey } = useWallet();

  const solAddress = solPublicKey?.toBase58() ?? null;
  const hasAnyWallet = !!(evmAddress || solAddress);

  const { data: balances, isFetching, refetch } = useQuery({
    queryKey: ["gateway-balances", evmAddress, solAddress],
    queryFn: async () => {
      const sources: { domain: number; depositor: string }[] = [];

      // EVM chains — each uses the EVM address
      if (evmAddress) {
        Object.values(DOMAINS).forEach((domain) => {
          sources.push({ domain, depositor: evmAddress });
        });
      }

      // Solana — uses the base58 public key, domain 5
      if (solAddress) {
        sources.push({ domain: SOLANA_DOMAIN, depositor: solAddress });
      }

      if (sources.length === 0) return null;

      const res = await fetch(
        "https://gateway-api-testnet.circle.com/v1/balances",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token: "USDC", sources }),
        },
      );

      if (!res.ok) throw new Error("Failed to fetch balances");
      const data = await res.json();
      return data.balances as { domain: number; balance: string }[];
    },
    enabled: hasAnyWallet,
    refetchInterval: 10000,
  });

  const totalBalance =
    balances?.reduce(
      (acc: number, item: { domain: number; balance: string }) =>
        acc + parseFloat(item.balance),
      0,
    ) ?? 0;

  const getDomainName = (domainId: number) => {
    if (domainId === SOLANA_DOMAIN) return "Solana (Devnet)";
    const entry = Object.values(chainConfigs).find(
      (c) => c.domainId === domainId,
    );
    return entry ? entry.name : `Domain ${domainId}`;
  };

  return (
    <aside className="sidebar glass-panel">
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          marginBottom: "16px",
        }}
      >
        <h2 style={{ margin: 0 }}>
          <Wallet size={24} />
          Unified Balances
        </h2>
        {isFetching && (
          <RefreshCcw
            size={14}
            className="loader"
            style={{ animation: "spin 1s linear infinite" }}
          />
        )}
      </div>

      {/* Connected wallet addresses */}
      {hasAnyWallet && (
        <div
          style={{
            marginBottom: "16px",
            display: "flex",
            flexDirection: "column",
            gap: "8px",
          }}
        >
          {evmAddress && (
            <div
              style={{
                background: "rgba(255,255,255,0.04)",
                borderRadius: "10px",
                padding: "10px 12px",
                border: "1px solid rgba(255,255,255,0.07)",
              }}
            >
              <div
                style={{
                  fontSize: "10px",
                  color: "var(--text-muted)",
                  textTransform: "uppercase",
                  letterSpacing: "1px",
                  marginBottom: "3px",
                }}
              >
                EVM Address
              </div>
              <div
                style={{
                  fontFamily: "monospace",
                  fontSize: "12px",
                  color: "#a78bfa",
                  wordBreak: "break-all",
                }}
                title={evmAddress}
              >
                {truncate(evmAddress, 6)}
              </div>
            </div>
          )}

          {solAddress && (
            <div
              style={{
                background: "rgba(255,255,255,0.04)",
                borderRadius: "10px",
                padding: "10px 12px",
                border: "1px solid rgba(255,255,255,0.07)",
              }}
            >
              <div
                style={{
                  fontSize: "10px",
                  color: "var(--text-muted)",
                  textTransform: "uppercase",
                  letterSpacing: "1px",
                  marginBottom: "3px",
                }}
              >
                Solana Address
              </div>
              <div
                style={{
                  fontFamily: "monospace",
                  fontSize: "12px",
                  color: "#14F195",
                  wordBreak: "break-all",
                }}
                title={solAddress}
              >
                {truncate(solAddress, 6)}
              </div>
            </div>
          )}
        </div>
      )}

      {!hasAnyWallet ? (
        <p style={{ color: "var(--text-muted)", fontSize: "14px" }}>
          Connect an EVM or Solana wallet to view your Gateway balances.
        </p>
      ) : (
        <div className="balance-list">
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              marginBottom: "8px",
            }}
          >
            <span
              style={{
                fontSize: "12px",
                color: "var(--text-muted)",
                textTransform: "uppercase",
                letterSpacing: "1px",
              }}
            >
              Networks
            </span>
            <button
              onClick={() => refetch()}
              style={{
                background: "none",
                border: "none",
                cursor: "pointer",
                color: "var(--text-muted)",
                padding: "2px",
              }}
              title="Refresh"
            >
              <RefreshCcw size={13} />
            </button>
          </div>

          {balances?.map((item) => (
            <div
              className="balance-item"
              key={item.domain}
              style={
                item.domain === SOLANA_DOMAIN
                  ? { borderLeft: "2px solid #14F195" }
                  : undefined
              }
            >
              <div className="balance-chain">
                <span className="balance-chain-name">
                  {getDomainName(item.domain)}
                </span>
                <span className="balance-domain">Domain {item.domain}</span>
              </div>
              <div
                className="balance-amount"
                style={
                  item.domain === SOLANA_DOMAIN ? { color: "#14F195" } : undefined
                }
              >
                {parseFloat(item.balance).toFixed(2)}
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="total-balance">
        <div className="total-balance-label">Total Unified USDC</div>
        <div className="total-balance-value">${totalBalance.toFixed(2)}</div>
      </div>
    </aside>
  );
}
