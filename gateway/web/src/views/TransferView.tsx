import { useState, type ReactNode } from "react";
import {
  useAccount,
  useSignTypedData,
  useWriteContract,
} from "wagmi";
import { pad, parseUnits, zeroAddress, formatUnits, type Hex } from "viem";
import { WalletConnectors } from "../components/WalletConnectors";
import {
  GATEWAY_WALLET_ADDRESS,
  GATEWAY_MINTER_ADDRESS,
  chainConfigs,
  type ChainKey,
} from "../config/chains";
import { useWallet } from "@solana/wallet-adapter-react";
import {
  ArrowRight,
  CheckCircle2,
  Zap,
  RotateCcw,
  Plus,
  X,
} from "lucide-react";

// ─── Constants ───────────────────────────────────────────────────────────────

const GATEWAY_API = "https://gateway-api-testnet.circle.com";

// ─── EIP-712 Type Definitions ────────────────────────────────────────────────

const transferSpecTypes = [
  { name: "version", type: "uint32" },
  { name: "sourceDomain", type: "uint32" },
  { name: "destinationDomain", type: "uint32" },
  { name: "sourceContract", type: "bytes32" },
  { name: "destinationContract", type: "bytes32" },
  { name: "sourceToken", type: "bytes32" },
  { name: "destinationToken", type: "bytes32" },
  { name: "sourceDepositor", type: "bytes32" },
  { name: "destinationRecipient", type: "bytes32" },
  { name: "sourceSigner", type: "bytes32" },
  { name: "destinationCaller", type: "bytes32" },
  { name: "value", type: "uint256" },
  { name: "salt", type: "bytes32" },
  { name: "hookData", type: "bytes" },
] as const;

const burnIntentTypes = [
  { name: "maxBlockHeight", type: "uint256" },
  { name: "maxFee", type: "uint256" },
  { name: "spec", type: "TransferSpec" },
] as const;

// BurnIntentSet wraps multiple BurnIntents for a single EIP-712 signature
const burnIntentSetTypes = [
  { name: "intents", type: "BurnIntent[]" },
] as const;

// ─── Gateway Minter ABI ──────────────────────────────────────────────────────

const gatewayMinterAbi = [
  {
    type: "function",
    name: "gatewayMint",
    inputs: [
      { name: "attestationPayload", type: "bytes" },
      { name: "signature", type: "bytes" },
    ],
    outputs: [],
    stateMutability: "nonpayable",
  },
] as const;

// ─── Helpers ─────────────────────────────────────────────────────────────────

function addressToBytes32(address: string): Hex {
  return pad(address.toLowerCase() as Hex, { size: 32 });
}

function randomBytes32(): Hex {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return `0x${Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")}` as Hex;
}

// Safely serializes BigInt values for JSON
function bigintReplacer(_key: string, val: unknown) {
  return typeof val === "bigint" ? val.toString() : val;
}

function makeDefaultIntent(): IntentForm {
  return {
    id: crypto.randomUUID(),
    sourceChain: "sepolia",
    destChain: "baseSepolia",
    amount: "",
    recipient: "",
  };
}

// ─── Types ───────────────────────────────────────────────────────────────────

type FlowStep = "idle" | "estimated" | "signed" | "attested";

interface IntentForm {
  id: string;
  sourceChain: ChainKey;
  destChain: ChainKey;
  amount: string;
  recipient: string;
}

interface BurnIntentSpec {
  version: number;
  sourceDomain: number;
  destinationDomain: number;
  sourceContract: Hex;
  destinationContract: Hex;
  sourceToken: Hex;
  destinationToken: Hex;
  sourceDepositor: Hex;
  destinationRecipient: Hex;
  sourceSigner: Hex;
  destinationCaller: Hex;
  value: bigint;
  salt: Hex;
  hookData: Hex;
}

interface EstimatedIntent {
  id: string;
  destChain: ChainKey;
  maxBlockHeight: bigint;
  maxFee: bigint;
  spec: BurnIntentSpec; // our locally generated spec, preserving the original salt
}

interface AttestationResult {
  transferId?: string;
  attestation: Hex;
  signature: Hex;
  fees?: {
    total?: string;
    token?: string;
    perIntent?: Array<{ domain: number; baseFee: string; transferFee: string }>;
  };
}

// ─── Response Parsing ────────────────────────────────────────────────────────

function parseEstimateResponse(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  json: any[],
  forms: IntentForm[],
  localSpecs: BurnIntentSpec[],
): EstimatedIntent[] {
  const first = json[0];

  // Format A: [{ burnIntentSet: { intents: [...] } }]  — multiple
  if (first?.burnIntentSet?.intents) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return first.burnIntentSet.intents.map((item: any, i: number) => ({
      id: forms[i].id,
      destChain: forms[i].destChain,
      maxBlockHeight: BigInt(item.maxBlockHeight),
      maxFee: BigInt(item.maxFee),
      spec: localSpecs[i], // preserve our salt
    }));
  }

  // Format B: [{ burnIntent: { maxBlockHeight, maxFee, spec } }]  — single
  if (first?.burnIntent) {
    const item = first.burnIntent;
    return [
      {
        id: forms[0].id,
        destChain: forms[0].destChain,
        maxBlockHeight: BigInt(item.maxBlockHeight),
        maxFee: BigInt(item.maxFee),
        spec: localSpecs[0],
      },
    ];
  }

  // Format C: [{ intents: [...] }]  — set without burnIntentSet wrapper
  if (first?.intents) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return first.intents.map((item: any, i: number) => ({
      id: forms[i].id,
      destChain: forms[i].destChain,
      maxBlockHeight: BigInt(item.maxBlockHeight),
      maxFee: BigInt(item.maxFee),
      spec: localSpecs[i],
    }));
  }

  // Format D: [{ maxBlockHeight, maxFee, spec }, ...]  — flat array
  if (first?.maxBlockHeight !== undefined) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return json.map((item: any, i: number) => ({
      id: forms[i].id,
      destChain: forms[i].destChain,
      maxBlockHeight: BigInt(item.maxBlockHeight),
      maxFee: BigInt(item.maxFee),
      spec: localSpecs[i],
    }));
  }

  throw new Error(
    `Unexpected /v1/estimate response shape: ${JSON.stringify(first).slice(0, 200)}`,
  );
}

// ─── Component ───────────────────────────────────────────────────────────────

export function TransferView() {
  const { address, isConnected } = useAccount();
  const { publicKey: solPublicKey } = useWallet();

  // Intent forms (the mutable list the user edits)
  const [forms, setForms] = useState<IntentForm[]>([makeDefaultIntent()]);

  // Flow step
  const [step, setStep] = useState<FlowStep>("idle");

  // Async loading flags
  const [isEstimating, setIsEstimating] = useState(false);
  const [isAttesting, setIsAttesting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Step data
  const [estimatedIntents, setEstimatedIntents] = useState<EstimatedIntent[]>(
    [],
  );
  const [userSignature, setUserSignature] = useState<Hex | null>(null);
  const [attestation, setAttestation] = useState<AttestationResult | null>(
    null,
  );
  const [mintedChains, setMintedChains] = useState<Record<string, string>>({}); // chainKey → txHash
  const [mintingChain, setMintingChain] = useState<ChainKey | null>(null);

  // Wagmi
  const { signTypedDataAsync, isPending: isSigning } = useSignTypedData();
  const { writeContractAsync: mint } = useWriteContract();

  // Derived
  const isFormLocked = step !== "idle";
  const isSingleIntent = forms.length === 1;
  const canEstimate =
    isConnected &&
    forms.every(
      (f) => f.amount && !isNaN(Number(f.amount)) && Number(f.amount) > 0,
    );
  const uniqueDestChains =
    step === "attested"
      ? ([...new Set(estimatedIntents.map((ei) => ei.destChain))] as ChainKey[])
      : [];
  const allMinted =
    uniqueDestChains.length > 0 &&
    uniqueDestChains.every((c) => !!mintedChains[c]);

  // ─── Intent List Management ──────────────────────────────────────────────

  const addIntent = () =>
    setForms((prev) => [...prev, makeDefaultIntent()]);

  const removeIntent = (id: string) =>
    setForms((prev) => prev.filter((f) => f.id !== id));

  const updateIntent = (id: string, patch: Partial<IntentForm>) =>
    setForms((prev) =>
      prev.map((f) => (f.id === id ? { ...f, ...patch } : f)),
    );

  // ─── Build partial spec for /v1/estimate ────────────────────────────────
  // Salt is generated here and locked in; same spec is used for signing.

  function buildPartialSpec(form: IntentForm, depositor: Hex): BurnIntentSpec {
    const recipientAddr =
      form.recipient && form.recipient.startsWith("0x")
        ? (form.recipient as Hex)
        : depositor;
    const srcConf = chainConfigs[form.sourceChain];
    const dstConf = chainConfigs[form.destChain];
    return {
      version: 1,
      sourceDomain: srcConf.domainId,
      destinationDomain: dstConf.domainId,
      sourceContract: addressToBytes32(GATEWAY_WALLET_ADDRESS),
      destinationContract: addressToBytes32(GATEWAY_MINTER_ADDRESS),
      sourceToken: addressToBytes32(srcConf.usdcAddress),
      destinationToken: addressToBytes32(dstConf.usdcAddress),
      sourceDepositor: addressToBytes32(depositor),
      destinationRecipient: addressToBytes32(recipientAddr),
      sourceSigner: addressToBytes32(depositor),
      destinationCaller: addressToBytes32(zeroAddress),
      value: parseUnits(form.amount, 6),
      salt: randomBytes32(), // locked in at estimate time
      hookData: "0x",
    };
  }

  // ─── Step 1: Estimate ────────────────────────────────────────────────────

  const handleEstimate = async () => {
    if (!address) return;
    setError(null);
    setIsEstimating(true);
    try {
      // Build specs now — salt is generated here and reused for signing
      const localSpecs = forms.map((f) => buildPartialSpec(f, address));

      // Single → PartialBurnIntent   Multiple → PartialBurnIntentSet
      const body = isSingleIntent
        ? [{ spec: localSpecs[0] }]
        : [{ intents: localSpecs.map((spec) => ({ spec })) }];

      const res = await fetch(`${GATEWAY_API}/v1/estimate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body, bigintReplacer),
      });
      if (!res.ok) {
        throw new Error(`API ${res.status}: ${await res.text()}`);
      }
      const json = await res.json();
      const parsed = parseEstimateResponse(json, forms, localSpecs);
      setEstimatedIntents(parsed);
      setStep("estimated");
    } catch (e) {
      console.error(e);
      setError(e instanceof Error ? e.message : "Estimation failed");
    } finally {
      setIsEstimating(false);
    }
  };

  // ─── Step 2: Sign ────────────────────────────────────────────────────────

  const handleSign = async () => {
    if (estimatedIntents.length === 0) return;
    setError(null);
    try {
      const intentMessages = estimatedIntents.map((ei) => ({
        maxBlockHeight: ei.maxBlockHeight,
        maxFee: ei.maxFee,
        spec: ei.spec,
      }));

      let sig: Hex;
      if (isSingleIntent) {
        // Single → sign as BurnIntent
        sig = await signTypedDataAsync({
          domain: { name: "GatewayWallet", version: "1" },
          types: {
            TransferSpec: transferSpecTypes,
            BurnIntent: burnIntentTypes,
          },
          primaryType: "BurnIntent",
          message: intentMessages[0],
        });
      } else {
        // Multiple EVM → sign all as BurnIntentSet (one signature)
        sig = await signTypedDataAsync({
          domain: { name: "GatewayWallet", version: "1" },
          types: {
            BurnIntentSet: burnIntentSetTypes,
            BurnIntent: burnIntentTypes,
            TransferSpec: transferSpecTypes,
          },
          primaryType: "BurnIntentSet",
          message: { intents: intentMessages },
        });
      }

      setUserSignature(sig);
      setStep("signed");
    } catch (e) {
      console.error(e);
      setError(e instanceof Error ? e.message : "Signing failed");
    }
  };

  // ─── Step 3: Attest ──────────────────────────────────────────────────────

  const handleAttest = async () => {
    if (!userSignature || estimatedIntents.length === 0) return;
    setError(null);
    setIsAttesting(true);
    try {
      const intentObjs = estimatedIntents.map((ei) => ({
        maxBlockHeight: ei.maxBlockHeight,
        maxFee: ei.maxFee,
        spec: ei.spec,
      }));

      // Single → SignedBurnIntent   Multiple → SignedBurnIntentSet
      const body = isSingleIntent
        ? [{ burnIntent: intentObjs[0], signature: userSignature }]
        : [{ burnIntentSet: { intents: intentObjs }, signature: userSignature }];

      const res = await fetch(`${GATEWAY_API}/v1/transfer`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body, bigintReplacer),
      });
      if (!res.ok) {
        throw new Error(`API ${res.status}: ${await res.text()}`);
      }
      const json = await res.json();
      setAttestation({
        transferId: json.transferId,
        attestation: json.attestation as Hex,
        signature: json.signature as Hex,
        fees: json.fees,
      });
      setStep("attested");
    } catch (e) {
      console.error(e);
      setError(e instanceof Error ? e.message : "Attestation request failed");
    } finally {
      setIsAttesting(false);
    }
  };

  // ─── Step 4: Mint ────────────────────────────────────────────────────────

  const handleMint = async (destChainKey: ChainKey) => {
    if (!attestation) return;
    setError(null);
    setMintingChain(destChainKey);
    try {
      const txHash = await mint({
        address: GATEWAY_MINTER_ADDRESS,
        abi: gatewayMinterAbi,
        functionName: "gatewayMint",
        args: [attestation.attestation, attestation.signature],
        chain: chainConfigs[destChainKey].chain,
      });
      setMintedChains((prev) => ({ ...prev, [destChainKey]: txHash }));
    } catch (e) {
      console.error(e);
      setError(e instanceof Error ? e.message : "Mint failed");
    } finally {
      setMintingChain(null);
    }
  };

  // ─── Reset ───────────────────────────────────────────────────────────────

  const handleReset = () => {
    setForms([makeDefaultIntent()]);
    setStep("idle");
    setEstimatedIntents([]);
    setUserSignature(null);
    setAttestation(null);
    setMintedChains({});
    setMintingChain(null);
    setError(null);
  };

  // ─── Render ──────────────────────────────────────────────────────────────

  return (
    <div className="view-content">
      <div className="view-header">
        <h1>Transfer USDC</h1>
        <p>
          Cross-chain transfer via burn intents. Estimate fees, sign, attest,
          then mint on the destination chain.
        </p>
      </div>

      <WalletConnectors />

      <div className="card-grid">
        {/* ── EVM Transfer Card (full width) ──────────────────────────────── */}
        <div className="card" style={{ gridColumn: "1 / -1" }}>
          {/* Card header */}
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
            }}
          >
            <h3>
              <Zap size={20} style={{ color: "var(--accent-blue)" }} />
              EVM Cross-Chain Transfer
              {forms.length > 1 && (
                <span
                  style={{
                    fontSize: "13px",
                    fontWeight: 400,
                    color: "var(--text-muted)",
                    marginLeft: "8px",
                  }}
                >
                  · {forms.length} intents (signed as BurnIntentSet)
                </span>
              )}
            </h3>
            {step !== "idle" && (
              <button
                onClick={handleReset}
                style={{
                  background: "transparent",
                  border: "1px solid rgba(255,255,255,0.15)",
                  color: "var(--text-muted)",
                  borderRadius: "8px",
                  padding: "6px 14px",
                  cursor: "pointer",
                  fontSize: "13px",
                  display: "flex",
                  alignItems: "center",
                  gap: "6px",
                }}
              >
                <RotateCcw size={13} /> Reset
              </button>
            )}
          </div>

          {/* ── Intent List ─────────────────────────────────────────────────── */}
          <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
            {forms.map((form, idx) => {
              const estimated = estimatedIntents.find((e) => e.id === form.id);
              return (
                <IntentRow
                  key={form.id}
                  form={form}
                  index={idx}
                  total={forms.length}
                  locked={isFormLocked}
                  estimated={estimated}
                  depositorAddress={address}
                  onChange={(patch) => updateIntent(form.id, patch)}
                  onRemove={() => removeIntent(form.id)}
                />
              );
            })}

            {/* Add button — only when editing */}
            {!isFormLocked && (
              <button
                onClick={addIntent}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: "8px",
                  padding: "12px",
                  background: "rgba(14,165,233,0.06)",
                  border: "1px dashed rgba(14,165,233,0.3)",
                  borderRadius: "12px",
                  color: "var(--accent-blue)",
                  cursor: "pointer",
                  fontSize: "14px",
                  fontWeight: 500,
                  transition: "all 0.2s ease",
                }}
              >
                <Plus size={16} /> Add Burn Intent
              </button>
            )}
          </div>

          {/* ── 4-Step Flow ──────────────────────────────────────────────────── */}
          <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
            {/* Step 1: Estimate */}
            <StepRow
              num={1}
              title="Estimate Fees"
              description="Call /v1/estimate to get maxFee and maxBlockHeight without signatures"
              completed={step !== "idle"}
              active={step === "idle"}
            >
              <button
                className="btn"
                style={{
                  padding: "10px 20px",
                  fontSize: "14px",
                  whiteSpace: "nowrap",
                }}
                onClick={handleEstimate}
                disabled={!canEstimate || isEstimating}
              >
                {isEstimating ? "Estimating..." : "Estimate"}
                {!isEstimating && <ArrowRight size={15} />}
              </button>
            </StepRow>

            {/* Step 2: Sign */}
            <StepRow
              num={2}
              title={
                isSingleIntent
                  ? "Sign Burn Intent"
                  : `Sign BurnIntentSet (${estimatedIntents.length} intents)`
              }
              description={
                isSingleIntent
                  ? "EIP-712 signature over a single BurnIntent"
                  : "One EIP-712 signature covers all intents as a BurnIntentSet"
              }
              completed={step === "signed" || step === "attested"}
              active={step === "estimated"}
            >
              {step === "estimated" && (
                <button
                  className="btn"
                  style={{
                    padding: "10px 20px",
                    fontSize: "14px",
                    whiteSpace: "nowrap",
                  }}
                  onClick={handleSign}
                  disabled={isSigning}
                >
                  {isSigning ? "Signing..." : "Sign"}
                  {!isSigning && <ArrowRight size={15} />}
                </button>
              )}
            </StepRow>

            {/* Step 3: Attest */}
            <StepRow
              num={3}
              title="Request Attestation"
              description="POST signed intent(s) to /v1/transfer — Circle verifies balance and issues attestation"
              completed={step === "attested"}
              active={step === "signed"}
            >
              {step === "signed" && (
                <button
                  className="btn"
                  style={{
                    padding: "10px 20px",
                    fontSize: "14px",
                    whiteSpace: "nowrap",
                  }}
                  onClick={handleAttest}
                  disabled={isAttesting}
                >
                  {isAttesting ? "Attesting..." : "Attest"}
                  {!isAttesting && <ArrowRight size={15} />}
                </button>
              )}
            </StepRow>

            {/* Step 4: Mint — one button per unique destination */}
            <StepRow
              num={4}
              title="Mint on Destination"
              description={
                step === "attested"
                  ? `Call gatewayMint on ${uniqueDestChains.map((c) => chainConfigs[c].name).join(", ")}`
                  : "Call gatewayMint on each destination chain with the attestation payload"
              }
              completed={allMinted}
              active={step === "attested" && !allMinted}
            >
              {step === "attested" && (
                <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                  {uniqueDestChains.map((chainKey) => {
                    const txHash = mintedChains[chainKey];
                    const isMintingThis = mintingChain === chainKey;
                    return txHash ? (
                      <div
                        key={chainKey}
                        style={{
                          display: "flex",
                          flexDirection: "column",
                          gap: "4px",
                          padding: "8px 14px",
                          background: "rgba(16,185,129,0.1)",
                          borderRadius: "8px",
                          fontSize: "13px",
                          color: "#10b981",
                        }}
                      >
                        <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                          <CheckCircle2 size={14} />
                          {chainConfigs[chainKey].name}
                        </div>
                        <span
                          style={{
                            color: "var(--text-muted)",
                            fontSize: "11px",
                            wordBreak: "break-all",
                          }}
                        >
                          {txHash}
                        </span>
                      </div>
                    ) : (
                      <button
                        key={chainKey}
                        className="btn"
                        style={{
                          padding: "8px 16px",
                          fontSize: "13px",
                          whiteSpace: "nowrap",
                        }}
                        onClick={() => handleMint(chainKey)}
                        disabled={!!mintingChain}
                      >
                        {isMintingThis ? "Minting..." : `Mint · ${chainConfigs[chainKey].name}`}
                        {!isMintingThis && <ArrowRight size={13} />}
                      </button>
                    );
                  })}
                </div>
              )}
            </StepRow>
          </div>

          {/* ── Fee Summary (shown after estimation) ──────────────────────── */}
          {estimatedIntents.length > 0 && (
            <div
              style={{
                padding: "14px 16px",
                borderRadius: "10px",
                background: "rgba(14,165,233,0.06)",
                border: "1px solid rgba(14,165,233,0.15)",
              }}
            >
              <div
                style={{
                  fontSize: "12px",
                  color: "var(--text-muted)",
                  marginBottom: "10px",
                  fontWeight: 600,
                  textTransform: "uppercase",
                  letterSpacing: "0.05em",
                }}
              >
                Estimated Fees
              </div>
              <div
                style={{ display: "flex", flexDirection: "column", gap: "6px" }}
              >
                {estimatedIntents.map((ei, i) => {
                  const srcConf = chainConfigs[forms[i]?.sourceChain ?? ei.spec.sourceDomain as unknown as ChainKey];
                  return (
                    <div
                      key={ei.id}
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        fontSize: "13px",
                      }}
                    >
                      <span style={{ color: "var(--text-muted)" }}>
                        Intent {i + 1} · {srcConf?.name ?? `Domain ${ei.spec.sourceDomain}`} →{" "}
                        {chainConfigs[ei.destChain].name}
                      </span>
                      <span
                        style={{
                          fontFamily: "Outfit",
                          fontWeight: 600,
                          color: "var(--accent-blue)",
                        }}
                      >
                        ≤ {formatUnits(ei.maxFee, 6)} USDC
                      </span>
                    </div>
                  );
                })}
                {/* Actual fees from attestation */}
                {attestation?.fees?.total && (
                  <div
                    style={{
                      borderTop: "1px solid rgba(255,255,255,0.06)",
                      paddingTop: "8px",
                      marginTop: "4px",
                      display: "flex",
                      justifyContent: "space-between",
                      fontSize: "13px",
                    }}
                  >
                    <span style={{ color: "var(--text-muted)" }}>
                      Actual total fee
                    </span>
                    <span style={{ fontFamily: "Outfit", fontWeight: 600 }}>
                      {parseFloat(attestation.fees.total).toFixed(6)}{" "}
                      {attestation.fees.token ?? "USDC"}
                    </span>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* ── Error ─────────────────────────────────────────────────────── */}
          {error && (
            <div
              style={{
                color: "#ef4444",
                background: "rgba(239,68,68,0.08)",
                padding: "12px 16px",
                borderRadius: "10px",
                fontSize: "13px",
                border: "1px solid rgba(239,68,68,0.2)",
                wordBreak: "break-word",
              }}
            >
              {error}
            </div>
          )}

          {/* ── Debug: Estimated Intents ──────────────────────────────────── */}
          {estimatedIntents.length > 0 && (
            <details>
              <summary
                style={{
                  color: "var(--text-muted)",
                  fontSize: "12px",
                  cursor: "pointer",
                  userSelect: "none",
                }}
              >
                Estimated intents (debug)
              </summary>
              <pre
                style={{
                  fontSize: "11px",
                  color: "var(--text-muted)",
                  background: "rgba(0,0,0,0.3)",
                  padding: "12px",
                  borderRadius: "8px",
                  overflow: "auto",
                  marginTop: "8px",
                  maxHeight: "200px",
                }}
              >
                {JSON.stringify(estimatedIntents, bigintReplacer, 2)}
              </pre>
              {userSignature && (
                <div
                  style={{
                    fontSize: "11px",
                    color: "var(--text-muted)",
                    marginTop: "6px",
                    wordBreak: "break-all",
                  }}
                >
                  Signature ({forms.length > 1 ? "BurnIntentSet" : "BurnIntent"}
                  ): {userSignature}
                </div>
              )}
            </details>
          )}

          {/* ── Debug: Attestation ────────────────────────────────────────── */}
          {attestation && (
            <details>
              <summary
                style={{
                  color: "var(--text-muted)",
                  fontSize: "12px",
                  cursor: "pointer",
                  userSelect: "none",
                }}
              >
                Attestation (debug)
              </summary>
              <div
                style={{
                  fontSize: "11px",
                  color: "var(--text-muted)",
                  marginTop: "8px",
                  background: "rgba(0,0,0,0.3)",
                  padding: "12px",
                  borderRadius: "8px",
                  wordBreak: "break-all",
                  display: "flex",
                  flexDirection: "column",
                  gap: "8px",
                }}
              >
                {attestation.transferId && (
                  <div>
                    <strong>Transfer ID:</strong> {attestation.transferId}
                  </div>
                )}
                <div>
                  <strong>Attestation:</strong>
                  <br />
                  {attestation.attestation}
                </div>
                <div>
                  <strong>Operator sig:</strong>
                  <br />
                  {attestation.signature}
                </div>
              </div>
            </details>
          )}
        </div>

        {/* ── Solana Transfer Card ──────────────────────────────────────────── */}
        <div className="card">
          <h3>Solana Transfer (Stub)</h3>
          <p style={{ color: "var(--text-muted)", fontSize: "14px" }}>
            Solana burn intents use Ed25519 signatures with a binary
            serialization format. Full implementation requires the Gateway
            Program IDL.
          </p>

          <div className="input-group">
            <label>Destination Chain</label>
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
            >
              {Object.entries(chainConfigs).map(([key, conf]) => (
                <option key={key} value={key} style={{ background: "#1a1e36" }}>
                  {conf.name}
                </option>
              ))}
            </select>
          </div>

          <div className="input-group">
            <label>Amount (USDC)</label>
            <div className="input-wrapper">
              <input type="number" placeholder="0.00" min="0" step="0.01" />
              <span className="input-suffix">USDC</span>
            </div>
          </div>

          <button
            className="btn"
            style={{ background: "linear-gradient(135deg, #14F195, #9945FF)" }}
            onClick={() =>
              alert(
                "Solana Gateway transfer requires the Gateway Program IDL. See https://developers.circle.com/gateway",
              )
            }
            disabled={!solPublicKey}
          >
            Sign & Transfer (Solana)
            <ArrowRight size={18} />
          </button>
        </div>

        {/* ── How It Works Card ─────────────────────────────────────────────── */}
        <div className="card">
          <h3>How It Works</h3>
          <div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
            {[
              {
                step: "1",
                label: "Estimate",
                desc: "POST partial specs (no fees) to /v1/estimate. Circle returns the exact maxFee and maxBlockHeight for each intent without requiring signatures.",
              },
              {
                step: "2",
                label: "Sign",
                desc: "Single intent → EIP-712 BurnIntent. Multiple EVM intents → EIP-712 BurnIntentSet (one signature covers all).",
              },
              {
                step: "3",
                label: "Attest",
                desc: "POST signed intent(s) to /v1/transfer. Circle verifies on-chain balance and returns an attestation payload + operator signature.",
              },
              {
                step: "4",
                label: "gatewayMint()",
                desc: "Call the Gateway Minter on each destination chain with the attestation and operator signature to mint USDC to the recipient.",
              },
            ].map(({ step, label, desc }) => (
              <div
                key={step}
                style={{ display: "flex", gap: "14px", alignItems: "flex-start" }}
              >
                <div
                  style={{
                    width: "26px",
                    height: "26px",
                    borderRadius: "50%",
                    background: "var(--accent-gradient)",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    fontSize: "12px",
                    fontWeight: 700,
                    flexShrink: 0,
                  }}
                >
                  {step}
                </div>
                <div>
                  <div style={{ fontWeight: 600, fontSize: "14px" }}>
                    {label}
                  </div>
                  <div
                    style={{
                      color: "var(--text-muted)",
                      fontSize: "13px",
                      marginTop: "3px",
                      lineHeight: 1.5,
                    }}
                  >
                    {desc}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── IntentRow ───────────────────────────────────────────────────────────────

function IntentRow({
  form,
  index,
  total,
  locked,
  estimated,
  depositorAddress,
  onChange,
  onRemove,
}: {
  form: IntentForm;
  index: number;
  total: number;
  locked: boolean;
  estimated?: EstimatedIntent;
  depositorAddress?: string;
  onChange: (patch: Partial<IntentForm>) => void;
  onRemove: () => void;
}) {
  const selectStyle: React.CSSProperties = {
    width: "100%",
    padding: "10px 12px",
    background: "rgba(0,0,0,0.2)",
    color: "white",
    border: "1px solid rgba(255,255,255,0.1)",
    borderRadius: "10px",
    outline: "none",
    fontSize: "13px",
  };

  return (
    <div
      style={{
        padding: "16px",
        borderRadius: "12px",
        background: estimated
          ? "rgba(16,185,129,0.05)"
          : "rgba(255,255,255,0.03)",
        border: `1px solid ${estimated ? "rgba(16,185,129,0.2)" : "rgba(255,255,255,0.07)"}`,
      }}
    >
      {/* Row header */}
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          marginBottom: "12px",
        }}
      >
        <span
          style={{
            fontSize: "12px",
            fontWeight: 600,
            color: "var(--text-muted)",
            textTransform: "uppercase",
            letterSpacing: "0.06em",
          }}
        >
          Intent {index + 1}
          {estimated && (
            <span
              style={{
                marginLeft: "8px",
                color: "var(--accent-blue)",
                textTransform: "none",
                letterSpacing: 0,
              }}
            >
              · max fee ≤ {formatUnits(estimated.maxFee, 6)} USDC
            </span>
          )}
        </span>
        {!locked && total > 1 && (
          <button
            onClick={onRemove}
            style={{
              background: "transparent",
              border: "none",
              color: "var(--text-muted)",
              cursor: "pointer",
              padding: "2px",
              display: "flex",
              alignItems: "center",
            }}
          >
            <X size={15} />
          </button>
        )}
      </div>

      {/* Chain row */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "1fr auto 1fr",
          gap: "10px",
          alignItems: "center",
          marginBottom: "10px",
        }}
      >
        <div className="input-group" style={{ gap: "4px" }}>
          <label style={{ fontSize: "11px" }}>Source</label>
          <select
            style={selectStyle}
            value={form.sourceChain}
            onChange={(e) => onChange({ sourceChain: e.target.value as ChainKey })}
            disabled={locked}
          >
            {Object.entries(chainConfigs).map(([key, conf]) => (
              <option key={key} value={key} style={{ background: "#1a1e36" }}>
                {conf.name} (D{conf.domainId})
              </option>
            ))}
          </select>
        </div>

        <span style={{ color: "var(--accent-blue)", fontSize: "18px" }}>→</span>

        <div className="input-group" style={{ gap: "4px" }}>
          <label style={{ fontSize: "11px" }}>Destination</label>
          <select
            style={selectStyle}
            value={form.destChain}
            onChange={(e) => onChange({ destChain: e.target.value as ChainKey })}
            disabled={locked}
          >
            {Object.entries(chainConfigs)
              .filter(([key]) => key !== form.sourceChain)
              .map(([key, conf]) => (
                <option key={key} value={key} style={{ background: "#1a1e36" }}>
                  {conf.name} (D{conf.domainId})
                </option>
              ))}
          </select>
        </div>
      </div>

      {/* Amount + Recipient */}
      <div
        style={{ display: "grid", gridTemplateColumns: "1fr 1.5fr", gap: "10px" }}
      >
        <div className="input-group" style={{ gap: "4px" }}>
          <label style={{ fontSize: "11px" }}>Amount</label>
          <div className="input-wrapper">
            <input
              type="number"
              placeholder="0.00"
              value={form.amount}
              onChange={(e) => onChange({ amount: e.target.value })}
              min="0"
              step="0.01"
              disabled={locked}
              style={{ fontSize: "15px" }}
            />
            <span className="input-suffix">USDC</span>
          </div>
        </div>

        <div className="input-group" style={{ gap: "4px" }}>
          <label style={{ fontSize: "11px" }}>
            Recipient (optional — defaults to you)
          </label>
          <div className="input-wrapper">
            <input
              type="text"
              placeholder={depositorAddress ?? "0x..."}
              value={form.recipient}
              onChange={(e) => onChange({ recipient: e.target.value })}
              style={{ paddingRight: "16px", fontSize: "12px" }}
              disabled={locked}
            />
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── StepRow ─────────────────────────────────────────────────────────────────

function StepRow({
  num,
  title,
  description,
  completed,
  active,
  warning,
  children,
}: {
  num: number;
  title: string;
  description: string;
  completed: boolean;
  active: boolean;
  warning?: boolean;
  children?: ReactNode;
}) {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: "14px",
        padding: "14px 16px",
        borderRadius: "12px",
        background: completed
          ? "rgba(16,185,129,0.07)"
          : active
            ? "rgba(14,165,233,0.07)"
            : "rgba(255,255,255,0.02)",
        border: `1px solid ${
          completed
            ? "rgba(16,185,129,0.25)"
            : warning
              ? "rgba(245,158,11,0.3)"
              : active
                ? "rgba(14,165,233,0.2)"
                : "rgba(255,255,255,0.05)"
        }`,
        opacity: !active && !completed ? 0.45 : 1,
        transition: "all 0.2s ease",
      }}
    >
      <div
        style={{
          width: "30px",
          height: "30px",
          borderRadius: "50%",
          background: completed
            ? "#10b981"
            : active
              ? "var(--accent-gradient)"
              : "rgba(255,255,255,0.08)",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          fontSize: "13px",
          fontWeight: 700,
          flexShrink: 0,
          color: "white",
        }}
      >
        {completed ? <CheckCircle2 size={15} /> : num}
      </div>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontWeight: 600, fontSize: "14px" }}>{title}</div>
        <div
          style={{
            color: warning ? "#f59e0b" : "var(--text-muted)",
            fontSize: "12px",
            marginTop: "2px",
          }}
        >
          {description}
        </div>
      </div>
      {children}
    </div>
  );
}
