import { useState } from "react";
import {
  useAccount,
  useWriteContract,
  useWaitForTransactionReceipt,
  usePublicClient,
} from "wagmi";
import { parseUnits, erc20Abi } from "viem";
import { WalletConnectors } from "../components/WalletConnectors";
import {
  GATEWAY_WALLET_ADDRESS,
  chainConfigs,
  type ChainKey,
} from "../config/chains";
import { ArrowRight, CheckCircle2 } from "lucide-react";
import { useWallet, useConnection } from "@solana/wallet-adapter-react";
import { Transaction } from "@solana/web3.js";
import {
  USDC_MINT_DEVNET,
  buildDepositInstruction,
} from "../utils/solanaGateway";

const gatewayWalletAbi = [
  {
    type: "function",
    name: "deposit",
    inputs: [
      { name: "token", type: "address" },
      { name: "value", type: "uint256" },
    ],
    outputs: [],
    stateMutability: "nonpayable",
  },
] as const;

export function DepositView() {
  // --- EVM ---
  const { isConnected, chainId } = useAccount();
  const publicClient = usePublicClient();
  const [amount, setAmount] = useState("");
  const [selectedChain, setSelectedChain] = useState<ChainKey>("sepolia");

  const config = chainConfigs[selectedChain];

  const {
    data: approveHash,
    writeContractAsync: approve,
    isPending: isApproving,
  } = useWriteContract();
  const {
    data: depositHash,
    writeContractAsync: deposit,
    isPending: isDepositing,
  } = useWriteContract();

  const { isLoading: isConfirmingApprove } = useWaitForTransactionReceipt({
    hash: approveHash,
  });
  const { isLoading: isConfirmingDeposit, isSuccess: isDepositSuccess } =
    useWaitForTransactionReceipt({ hash: depositHash });

  const handleEvmDeposit = async () => {
    if (!amount || isNaN(Number(amount))) return;
    try {
      const parsedAmount = parseUnits(amount, 6);

      const appHash = await approve({
        address: config.usdcAddress,
        abi: erc20Abi,
        functionName: "approve",
        args: [GATEWAY_WALLET_ADDRESS, parsedAmount],
      });

      if (publicClient) {
        await publicClient.waitForTransactionReceipt({ hash: appHash });
      }

      await deposit({
        address: GATEWAY_WALLET_ADDRESS,
        abi: gatewayWalletAbi,
        functionName: "deposit",
        args: [config.usdcAddress, parsedAmount],
      });

      setAmount("");
    } catch (error) {
      console.error("Deposit failed", error);
    }
  };

  const isChainMismatch = chainId !== config.chain.id;

  // --- Solana ---
  const { publicKey, sendTransaction } = useWallet();
  const { connection } = useConnection();

  const [solAmount, setSolAmount] = useState("");
  const [isSolDepositing, setIsSolDepositing] = useState(false);
  const [solDepositSig, setSolDepositSig] = useState<string | null>(null);
  const [solDepositError, setSolDepositError] = useState<string | null>(null);

  const handleSolanaDeposit = async () => {
    if (!publicKey || !solAmount || isNaN(Number(solAmount))) return;

    setSolDepositSig(null);
    setSolDepositError(null);

    try {
      setIsSolDepositing(true);

      const amount = BigInt(Math.floor(Number(solAmount) * 1e6));

      const instruction = buildDepositInstruction(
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

      setSolDepositSig(signature);
      setSolAmount("");
    } catch (e) {
      console.error("Solana deposit failed:", e);
      setSolDepositError(e instanceof Error ? e.message : String(e));
    } finally {
      setIsSolDepositing(false);
    }
  };

  return (
    <div className="view-content">
      <div className="view-header">
        <h1>Deposit USDC</h1>
        <p>
          Deposit your USDC to the Gateway Wallet to create a Unified Balance.
        </p>
      </div>

      <WalletConnectors />

      <div className="card-grid">
        {/* EVM Deposit */}
        <div className="card">
          <h3>EVM Deposit</h3>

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

          <div className="input-group">
            <label>Amount (USDC)</label>
            <div className="input-wrapper">
              <input
                type="number"
                placeholder="0.00"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                min="0"
                step="0.01"
              />
              <span className="input-suffix">USDC</span>
            </div>
          </div>

          {isChainMismatch && isConnected && (
            <div
              style={{ color: "#ef4444", fontSize: "14px", marginTop: "12px" }}
            >
              Please switch your wallet network to {config.name}.
            </div>
          )}

          <button
            className="btn"
            style={{ marginTop: "16px" }}
            onClick={handleEvmDeposit}
            disabled={
              !isConnected ||
              isChainMismatch ||
              !amount ||
              isApproving ||
              isConfirmingApprove ||
              isDepositing ||
              isConfirmingDeposit
            }
          >
            {isApproving || isConfirmingApprove
              ? "Approving USDC..."
              : isDepositing || isConfirmingDeposit
                ? "Depositing..."
                : "Deposit USDC"}
            {!(
              isApproving ||
              isConfirmingApprove ||
              isDepositing ||
              isConfirmingDeposit
            ) && <ArrowRight size={18} />}
          </button>

          {isDepositSuccess && depositHash && (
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
              <CheckCircle2 size={16} style={{ verticalAlign: "middle", marginRight: "6px" }} />
              Deposit Successful! Hash: {depositHash}
            </div>
          )}
        </div>

        {/* Solana Deposit */}
        <div className="card">
          <h3>Solana Deposit</h3>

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

          <div className="input-group">
            <label>Amount (USDC)</label>
            <div className="input-wrapper">
              <input
                type="number"
                placeholder="0.00"
                value={solAmount}
                onChange={(e) => setSolAmount(e.target.value)}
                min="0"
                step="0.01"
              />
              <span className="input-suffix">USDC</span>
            </div>
          </div>

          <button
            className="btn"
            style={{
              marginTop: "16px",
              background: "linear-gradient(135deg, #14F195, #9945FF)",
            }}
            onClick={handleSolanaDeposit}
            disabled={!publicKey || !solAmount || isSolDepositing}
          >
            {isSolDepositing ? "Depositing..." : "Deposit USDC (Solana)"}
            {!isSolDepositing && <ArrowRight size={18} />}
          </button>

          {solDepositSig && (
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
              <CheckCircle2 size={16} style={{ verticalAlign: "middle", marginRight: "6px" }} />
              Deposit Successful! Sig: {solDepositSig}
            </div>
          )}

          {solDepositError && (
            <div
              style={{
                color: "#ef4444",
                fontSize: "13px",
                marginTop: "12px",
                wordBreak: "break-all",
              }}
            >
              Error: {solDepositError}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
