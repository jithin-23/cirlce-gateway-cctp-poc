import { useState, useEffect, useCallback } from "react";
import {
  useAccount,
  useReadContract,
  useWriteContract,
  useWaitForTransactionReceipt,
} from "wagmi";
import {
  GATEWAY_WALLET_ADDRESS,
  chainConfigs,
  type ChainKey,
} from "../config/chains";
import { formatUnits } from "viem";
import { WalletConnectors } from "../components/WalletConnectors";
import { RefreshCcw, ArrowDownCircle, ArrowRightCircle } from "lucide-react";
import { useWallet, useConnection } from "@solana/wallet-adapter-react";
import { Transaction } from "@solana/web3.js";
import {
  USDC_MINT_DEVNET,
  fetchGatewayDepositBalance,
  buildInitiateWithdrawalInstruction,
  buildWithdrawInstruction,
  type GatewayDepositBalance,
} from "../utils/solanaGateway";

const gatewayWalletBalanceAbi = [
  {
    type: "function",
    name: "withdrawingBalance",
    inputs: [
      { name: "token", type: "address" },
      { name: "depositor", type: "address" },
    ],
    outputs: [{ name: "", type: "uint256" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "withdrawableBalance",
    inputs: [
      { name: "token", type: "address" },
      { name: "depositor", type: "address" },
    ],
    outputs: [{ name: "", type: "uint256" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "availableBalance",
    inputs: [
      { name: "token", type: "address" },
      { name: "depositor", type: "address" },
    ],
    outputs: [{ name: "", type: "uint256" }],
    stateMutability: "view",
  },
] as const;

const gatewayWalletWithdrawAbi = [
  {
    type: "function",
    name: "initiateWithdrawal",
    inputs: [
      { name: "token", type: "address" },
      { name: "value", type: "uint256" },
    ],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "withdraw",
    inputs: [{ name: "token", type: "address" }],
    outputs: [],
    stateMutability: "nonpayable",
  },
] as const;

const ZERO_BALANCE: GatewayDepositBalance = {
  available: 0n,
  withdrawing: 0n,
  withdrawable: 0n,
};

function formatUsdc(value: bigint): string {
  return (Number(value) / 1e6).toFixed(6);
}

export function WithdrawView() {
  const { address, isConnected, chainId } = useAccount();
  const [selectedChain, setSelectedChain] = useState<ChainKey>("sepolia");
  const [withdrawAmount, setWithdrawAmount] = useState("");

  const config = chainConfigs[selectedChain];
  const isChainMismatch = chainId !== config.chain.id;

  // Contracts
  const {
    writeContractAsync: initiateWithdrawal,
    isPending: isInitiating,
    data: initHash,
  } = useWriteContract();
  const {
    writeContractAsync: withdraw,
    isPending: isWithdrawing,
    data: withdrawHash,
  } = useWriteContract();

  const { isLoading: isConfirmingInit, isSuccess: initSuccess } =
    useWaitForTransactionReceipt({ hash: initHash });
  const { isLoading: isConfirmingWithdraw, isSuccess: withdrawSuccess } =
    useWaitForTransactionReceipt({ hash: withdrawHash });

  // Readers
  const commonReadArgs = {
    address: GATEWAY_WALLET_ADDRESS,
    abi: gatewayWalletBalanceAbi,
    args: [config.usdcAddress, address as `0x${string}`],
  } as const;

  const { data: availableBal, refetch: refetchAvail } = useReadContract({
    ...commonReadArgs,
    functionName: "availableBalance",
    query: { enabled: !!address, refetchInterval: 5000 },
  });

  const { data: withdrawingBal, refetch: refetchingIng } = useReadContract({
    ...commonReadArgs,
    functionName: "withdrawingBalance",
    query: { enabled: !!address, refetchInterval: 5000 },
  });

  const { data: withdrawableBal, refetch: refetchAble } = useReadContract({
    ...commonReadArgs,
    functionName: "withdrawableBalance",
    query: { enabled: !!address, refetchInterval: 5000 },
  });

  const handleInitiate = async () => {
    if (!withdrawAmount || isNaN(Number(withdrawAmount))) return;
    try {
      const parsedAmount = BigInt(Math.floor(Number(withdrawAmount) * 1e6));
      await initiateWithdrawal({
        address: GATEWAY_WALLET_ADDRESS,
        abi: gatewayWalletWithdrawAbi,
        functionName: "initiateWithdrawal",
        args: [config.usdcAddress, parsedAmount],
      });
    } catch (e) {
      console.error(e);
    }
  };

  const handleWithdraw = async () => {
    try {
      await withdraw({
        address: GATEWAY_WALLET_ADDRESS,
        abi: gatewayWalletWithdrawAbi,
        functionName: "withdraw",
        args: [config.usdcAddress],
      });
    } catch (e) {
      console.error(e);
    }
  };

  // --- Solana ---
  const { publicKey, sendTransaction } = useWallet();
  const { connection } = useConnection();

  const [solWithdrawAmount, setSolWithdrawAmount] = useState("");
  const [solBalance, setSolBalance] = useState<GatewayDepositBalance>(ZERO_BALANCE);
  const [isSolInitiating, setIsSolInitiating] = useState(false);
  const [isSolWithdrawing, setIsSolWithdrawing] = useState(false);
  const [solInitSig, setSolInitSig] = useState<string | null>(null);
  const [solWithdrawSig, setSolWithdrawSig] = useState<string | null>(null);
  const [solError, setSolError] = useState<string | null>(null);

  const refreshSolBalance = useCallback(async () => {
    if (!publicKey) {
      setSolBalance(ZERO_BALANCE);
      return;
    }
    try {
      const bal = await fetchGatewayDepositBalance(
        connection,
        publicKey,
        USDC_MINT_DEVNET,
      );
      setSolBalance(bal);
    } catch (e) {
      console.error("Failed to fetch Solana balance:", e);
    }
  }, [publicKey, connection]);

  // Poll Solana balances every 5 seconds when wallet is connected.
  useEffect(() => {
    refreshSolBalance();
    if (!publicKey) return;
    const id = setInterval(refreshSolBalance, 5000);
    return () => clearInterval(id);
  }, [publicKey, refreshSolBalance]);

  const handleSolanaInitiate = async () => {
    if (!publicKey || !solWithdrawAmount || isNaN(Number(solWithdrawAmount)))
      return;

    setSolInitSig(null);
    setSolError(null);

    try {
      setIsSolInitiating(true);

      const amount = BigInt(Math.floor(Number(solWithdrawAmount) * 1e6));

      const instruction = buildInitiateWithdrawalInstruction(
        publicKey,
        USDC_MINT_DEVNET,
        amount,
      );

      const { blockhash, lastValidBlockHeight } =
        await connection.getLatestBlockhash();

      const transaction = new Transaction({
        feePayer: publicKey,
        blockhash,
        lastValidBlockHeight,
      }).add(instruction);

      const signature = await sendTransaction(transaction, connection);

      await connection.confirmTransaction(
        { signature, blockhash, lastValidBlockHeight },
        "confirmed",
      );

      setSolInitSig(signature);
      setSolWithdrawAmount("");
      await refreshSolBalance();
    } catch (e) {
      console.error("Solana initiateWithdrawal failed:", e);
      setSolError(e instanceof Error ? e.message : String(e));
    } finally {
      setIsSolInitiating(false);
    }
  };

  const handleSolanaWithdraw = async () => {
    if (!publicKey) return;

    setSolWithdrawSig(null);
    setSolError(null);

    try {
      setIsSolWithdrawing(true);

      const instruction = buildWithdrawInstruction(
        publicKey,
        USDC_MINT_DEVNET,
      );

      const { blockhash, lastValidBlockHeight } =
        await connection.getLatestBlockhash();

      const transaction = new Transaction({
        feePayer: publicKey,
        blockhash,
        lastValidBlockHeight,
      }).add(instruction);

      const signature = await sendTransaction(transaction, connection);

      await connection.confirmTransaction(
        { signature, blockhash, lastValidBlockHeight },
        "confirmed",
      );

      setSolWithdrawSig(signature);
      await refreshSolBalance();
    } catch (e) {
      console.error("Solana withdraw failed:", e);
      setSolError(e instanceof Error ? e.message : String(e));
    } finally {
      setIsSolWithdrawing(false);
    }
  };

  return (
    <div className="view-content">
      <div className="view-header">
        <h1>Withdraw USDC</h1>
        <p>Withdraw your deposited USDC back to your wallet.</p>
      </div>

      <WalletConnectors />

      <div className="card-grid">
        {/* EVM Withdraw Section */}
        <div className="card">
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
            }}
          >
            <h3>Withdraw from Gateway (EVM)</h3>
            <button
              className="btn-secondary"
              style={{
                padding: "8px",
                borderRadius: "50%",
                background: "transparent",
                border: "none",
                color: "var(--text-muted)",
                cursor: "pointer",
              }}
              onClick={() => {
                refetchAvail();
                refetchingIng();
                refetchAble();
              }}
            >
              <RefreshCcw size={18} />
            </button>
          </div>

          <div className="input-group" style={{ marginBottom: "16px" }}>
            <label>Select Network</label>
            <select
              className="input-wrapper"
              style={{
                width: "100%",
                padding: "16px",
                background: "rgba(0,0,0,0.2)",
                color: "white",
                border: "1px solid rgba(255,255,255,0.1)",
                borderRadius: "12px",
                outline: "none",
              }}
              value={selectedChain}
              onChange={(e) => setSelectedChain(e.target.value as ChainKey)}
            >
              {Object.entries(chainConfigs).map(([key, conf]) => (
                <option key={key} value={key} style={{ background: "#1a1e36" }}>
                  {conf.name} (Chain ID: {conf.chain.id})
                </option>
              ))}
            </select>
          </div>

          {isChainMismatch && isConnected && (
            <div
              style={{ color: "#ef4444", fontSize: "14px", marginTop: "4px" }}
            >
              Switch your wallet network to {config.name} to interact.
            </div>
          )}

          <div
            style={{
              display: "grid",
              gridTemplateColumns: "1fr 1fr 1fr",
              gap: "16px",
              marginTop: "8px",
            }}
          >
            <div
              style={{
                background: "rgba(255,255,255,0.03)",
                padding: "16px",
                borderRadius: "12px",
                border: "1px solid rgba(255,255,255,0.05)",
              }}
            >
              <div
                style={{
                  fontSize: "12px",
                  color: "var(--text-muted)",
                  marginBottom: "4px",
                }}
              >
                Available
              </div>
              <div
                style={{
                  fontSize: "20px",
                  fontFamily: "Outfit",
                  fontWeight: 600,
                }}
              >
                {availableBal ? formatUnits(availableBal as bigint, 6) : "0.00"}
              </div>
            </div>
            <div
              style={{
                background: "rgba(255,255,255,0.03)",
                padding: "16px",
                borderRadius: "12px",
                border: "1px solid rgba(255,255,255,0.05)",
              }}
            >
              <div
                style={{
                  fontSize: "12px",
                  color: "var(--text-muted)",
                  marginBottom: "4px",
                }}
              >
                Pending
              </div>
              <div
                style={{
                  fontSize: "20px",
                  fontFamily: "Outfit",
                  fontWeight: 600,
                  color: "#f59e0b",
                }}
              >
                {withdrawingBal
                  ? formatUnits(withdrawingBal as bigint, 6)
                  : "0.00"}
              </div>
            </div>
            <div
              style={{
                background: "rgba(255,255,255,0.03)",
                padding: "16px",
                borderRadius: "12px",
                border: "1px solid rgba(255,255,255,0.05)",
              }}
            >
              <div
                style={{
                  fontSize: "12px",
                  color: "var(--text-muted)",
                  marginBottom: "4px",
                }}
              >
                Ready
              </div>
              <div
                style={{
                  fontSize: "20px",
                  fontFamily: "Outfit",
                  fontWeight: 600,
                  color: "#10b981",
                }}
              >
                {withdrawableBal
                  ? formatUnits(withdrawableBal as bigint, 6)
                  : "0.00"}
              </div>
            </div>
          </div>

          <div
            style={{
              display: "flex",
              gap: "16px",
              marginTop: "16px",
              flexDirection: "column",
            }}
          >
            <div className="input-group">
              <label>Amount to Initiate</label>
              <div className="input-wrapper">
                <input
                  type="number"
                  placeholder="0.00"
                  value={withdrawAmount}
                  onChange={(e) => setWithdrawAmount(e.target.value)}
                  min="0"
                  step="0.01"
                />
                <span className="input-suffix">USDC</span>
              </div>
            </div>

            <div style={{ display: "flex", gap: "12px" }}>
              <button
                className="btn"
                style={{ flex: 1 }}
                onClick={handleInitiate}
                disabled={
                  !isConnected ||
                  isChainMismatch ||
                  !withdrawAmount ||
                  isInitiating ||
                  isConfirmingInit
                }
              >
                <ArrowDownCircle size={18} />
                {isInitiating || isConfirmingInit ? "..." : "Initiate"}
              </button>
              <button
                className="btn"
                style={{
                  flex: 1,
                  background: "var(--panel-bg)",
                  border: "1px solid var(--accent-blue)",
                  color: "var(--accent-blue)",
                }}
                onClick={handleWithdraw}
                disabled={
                  !isConnected ||
                  isChainMismatch ||
                  isWithdrawing ||
                  isConfirmingWithdraw ||
                  !withdrawableBal ||
                  (withdrawableBal as bigint) === 0n
                }
              >
                <ArrowRightCircle size={18} />
                {isWithdrawing || isConfirmingWithdraw ? "..." : "Withdraw"}
              </button>
            </div>
          </div>

          {initSuccess && (
            <div
              className="status-badge"
              style={{
                color: "#f59e0b",
                background: "rgba(245, 158, 11, 0.1)",
                display: "block",
                wordBreak: "break-all",
                borderRadius: "12px",
              }}
            >
              Withdrawal Initiated! Hash: {initHash}
            </div>
          )}
          {withdrawSuccess && (
            <div
              className="status-badge"
              style={{
                color: "#10b981",
                background: "rgba(16, 185, 129, 0.1)",
                display: "block",
                wordBreak: "break-all",
                borderRadius: "12px",
              }}
            >
              Withdrawal Complete! Hash: {withdrawHash}
            </div>
          )}
        </div>

        {/* Solana Withdraw */}
        <div className="card">
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
            }}
          >
            <h3>Withdraw from Gateway (Solana)</h3>
            <button
              className="btn-secondary"
              style={{
                padding: "8px",
                borderRadius: "50%",
                background: "transparent",
                border: "none",
                color: "var(--text-muted)",
                cursor: "pointer",
              }}
              onClick={refreshSolBalance}
              disabled={!publicKey}
            >
              <RefreshCcw size={18} />
            </button>
          </div>

          <div className="input-group" style={{ marginBottom: "16px" }}>
            <label>Network</label>
            <div
              className="input-wrapper"
              style={{
                padding: "16px",
                background: "rgba(0,0,0,0.2)",
                border: "1px solid rgba(255,255,255,0.1)",
                borderRadius: "12px",
              }}
            >
              Devnet
            </div>
          </div>

          <div
            style={{
              display: "grid",
              gridTemplateColumns: "1fr 1fr 1fr",
              gap: "16px",
              marginTop: "8px",
            }}
          >
            <div
              style={{
                background: "rgba(255,255,255,0.03)",
                padding: "16px",
                borderRadius: "12px",
                border: "1px solid rgba(255,255,255,0.05)",
              }}
            >
              <div
                style={{
                  fontSize: "12px",
                  color: "var(--text-muted)",
                  marginBottom: "4px",
                }}
              >
                Available
              </div>
              <div
                style={{
                  fontSize: "20px",
                  fontFamily: "Outfit",
                  fontWeight: 600,
                }}
              >
                {formatUsdc(solBalance.available)}
              </div>
            </div>
            <div
              style={{
                background: "rgba(255,255,255,0.03)",
                padding: "16px",
                borderRadius: "12px",
                border: "1px solid rgba(255,255,255,0.05)",
              }}
            >
              <div
                style={{
                  fontSize: "12px",
                  color: "var(--text-muted)",
                  marginBottom: "4px",
                }}
              >
                Pending
              </div>
              <div
                style={{
                  fontSize: "20px",
                  fontFamily: "Outfit",
                  fontWeight: 600,
                  color: "#f59e0b",
                }}
              >
                {formatUsdc(solBalance.withdrawing)}
              </div>
            </div>
            <div
              style={{
                background: "rgba(255,255,255,0.03)",
                padding: "16px",
                borderRadius: "12px",
                border: "1px solid rgba(255,255,255,0.05)",
              }}
            >
              <div
                style={{
                  fontSize: "12px",
                  color: "var(--text-muted)",
                  marginBottom: "4px",
                }}
              >
                Ready
              </div>
              <div
                style={{
                  fontSize: "20px",
                  fontFamily: "Outfit",
                  fontWeight: 600,
                  color: "#10b981",
                }}
              >
                {formatUsdc(solBalance.withdrawable)}
              </div>
            </div>
          </div>

          <div
            style={{
              display: "flex",
              gap: "16px",
              marginTop: "16px",
              flexDirection: "column",
            }}
          >
            <div className="input-group">
              <label>Amount to Initiate</label>
              <div className="input-wrapper">
                <input
                  type="number"
                  placeholder="0.00"
                  value={solWithdrawAmount}
                  onChange={(e) => setSolWithdrawAmount(e.target.value)}
                  min="0"
                  step="0.01"
                />
                <span className="input-suffix">USDC</span>
              </div>
            </div>

            <div style={{ display: "flex", gap: "12px" }}>
              <button
                className="btn"
                style={{
                  flex: 1,
                  background: "linear-gradient(135deg, #14F195, #9945FF)",
                }}
                onClick={handleSolanaInitiate}
                disabled={
                  !publicKey ||
                  !solWithdrawAmount ||
                  isSolInitiating ||
                  solBalance.available === 0n
                }
              >
                <ArrowDownCircle size={18} />
                {isSolInitiating ? "..." : "Initiate"}
              </button>
              <button
                className="btn"
                style={{
                  flex: 1,
                  background: "var(--panel-bg)",
                  border: "1px solid #14F195",
                  color: "#14F195",
                }}
                onClick={handleSolanaWithdraw}
                disabled={
                  !publicKey ||
                  isSolWithdrawing ||
                  solBalance.withdrawable === 0n
                }
              >
                <ArrowRightCircle size={18} />
                {isSolWithdrawing ? "..." : "Withdraw"}
              </button>
            </div>
          </div>

          {solInitSig && (
            <div
              className="status-badge"
              style={{
                color: "#f59e0b",
                background: "rgba(245, 158, 11, 0.1)",
                display: "block",
                wordBreak: "break-all",
                borderRadius: "12px",
                marginTop: "12px",
              }}
            >
              Withdrawal Initiated! Sig: {solInitSig}
            </div>
          )}

          {solWithdrawSig && (
            <div
              className="status-badge"
              style={{
                color: "#10b981",
                background: "rgba(16, 185, 129, 0.1)",
                display: "block",
                wordBreak: "break-all",
                borderRadius: "12px",
                marginTop: "12px",
              }}
            >
              Withdrawal Complete! Sig: {solWithdrawSig}
            </div>
          )}

          {solError && (
            <div
              style={{
                color: "#ef4444",
                fontSize: "13px",
                marginTop: "12px",
                wordBreak: "break-all",
              }}
            >
              Error: {solError}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
