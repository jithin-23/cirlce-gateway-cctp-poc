/**
 * deposit-with-authorization.ts
 *
 * Demonstrates ERC-3009 "depositWithAuthorization" on Circle's Gateway.
 *
 * --- What is ERC-3009? ---
 * ERC-3009 is an extension to ERC-20 (implemented by USDC) that enables
 * "gasless" or "meta-transaction" style token transfers. Instead of the
 * two-step approve → transfer pattern, a token holder signs an off-chain
 * EIP-712 message called a TransferWithAuthorization. This message specifies:
 *
 *   from:        who the tokens come from (the signer)
 *   to:          who receives the tokens (the GatewayWallet)
 *   value:       how many tokens to transfer
 *   validAfter:  unix timestamp — authorization is invalid before this time
 *   validBefore: unix timestamp — authorization expires after this time
 *   nonce:       random bytes32 — prevents replay attacks
 *
 * The USDC contract holds a mapping of used nonces per address, so each
 * authorization can only be redeemed once.
 *
 * --- How depositWithAuthorization works ---
 * Instead of:
 *   [tx 1] usdc.approve(gatewayWallet, amount)
 *   [tx 2] gatewayWallet.deposit(usdc, amount)
 *
 * You do:
 *   [off-chain] sign the ERC-3009 typed data (free, no gas)
 *   [tx 1]     gatewayWallet.depositWithAuthorization(usdc, from, value,
 *                validAfter, validBefore, nonce, signature)
 *
 * The GatewayWallet contract calls usdc.transferWithAuthorization internally,
 * moving tokens from `from` to itself in one atomic step. This saves one
 * on-chain transaction and avoids leaving a dangling approval.
 *
 * --- EIP-712 Signing Strategy ---
 * We read the DOMAIN_SEPARATOR() directly from the USDC contract instead of
 * constructing it from name/version/chainId. This is more reliable because
 * some USDC deployments cache the domain separator at initialization time —
 * if the contract was migrated or upgraded on a different chainId, our
 * self-constructed domain would be wrong. Using the stored value is always
 * correct.
 */

import {
  createPublicClient,
  createWalletClient,
  getContract,
  http,
  formatUnits,
  keccak256,
  encodeAbiParameters,
  stringToBytes,
  concat,
  type Hex,
} from "viem";
import { randomBytes } from "node:crypto";
import {
  account,
  chainConfigs,
  parseSelectedChains,
  GATEWAY_WALLET_ADDRESS,
} from "./config.js";

const DEPOSIT_AMOUNT = 10_000000n; // 10 USDC (6 decimals)

// How far in the future the authorization expires (30 minutes).
// The USDC contract rejects the transfer if block.timestamp >= validBefore.
const VALID_FOR_SECONDS = 30 * 60;

// ---------------------------------------------------------------------------
// ERC-3009 typehashes.
//
// USDC exposes two authorization functions with identical fields but
// different type names — and therefore different typehashes:
//
//   transferWithAuthorization  — callable by anyone (msg.sender is unrestricted)
//   receiveWithAuthorization   — requires msg.sender == to (the payee pulls)
//
// The GatewayWallet `depositWithAuthorization(... bytes signature)` overload
// calls USDC's receiveWithAuthorization internally (ERC-7598 extension),
// so we must sign with RECEIVE_WITH_AUTHORIZATION_TYPEHASH.
//
// The other overload `depositWithAuthorization(... uint8 v, bytes32 r, bytes32 s)`
// calls transferWithAuthorization and uses TRANSFER_WITH_AUTHORIZATION_TYPEHASH.
// ---------------------------------------------------------------------------
const RECEIVE_WITH_AUTHORIZATION_TYPEHASH = keccak256(
  stringToBytes(
    "ReceiveWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)",
  ),
);

// ---------------------------------------------------------------------------
// GatewayWallet ABI — only the depositWithAuthorization function is needed.
//
// The `from` parameter is the token holder whose ERC-3009 signature covers
// this transfer. The Gateway passes it directly to USDC's
// transferWithAuthorization so USDC can verify the signature against `from`.
// ---------------------------------------------------------------------------
const gatewayWalletAbi = [
  {
    type: "function",
    name: "depositWithAuthorization",
    inputs: [
      { name: "token", type: "address" },
      { name: "from", type: "address" },
      { name: "value", type: "uint256" },
      { name: "validAfter", type: "uint256" },
      { name: "validBefore", type: "uint256" },
      { name: "nonce", type: "bytes32" },
      { name: "signature", type: "bytes" },
    ],
    outputs: [],
    stateMutability: "nonpayable",
  },
] as const;

// ---------------------------------------------------------------------------
// USDC ABI — only the read functions needed.
// DOMAIN_SEPARATOR() returns the stored EIP-712 domain separator used by
// the contract when verifying transferWithAuthorization signatures.
// ---------------------------------------------------------------------------
const usdcAbi = [
  {
    type: "function",
    name: "DOMAIN_SEPARATOR",
    inputs: [],
    outputs: [{ type: "bytes32" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "balanceOf",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ type: "uint256" }],
    stateMutability: "view",
  },
] as const;

// ---------------------------------------------------------------------------
// Build the EIP-712 digest for a TransferWithAuthorization.
//
// Steps:
//   1. structHash = keccak256(abi.encode(TYPEHASH, from, to, value, ...))
//   2. digest     = keccak256(0x1901 || domainSeparator || structHash)
//
// We pass the USDC contract's DOMAIN_SEPARATOR in directly (read on-chain)
// rather than recomputing it, so this works regardless of how the contract
// was initialized.
// ---------------------------------------------------------------------------
function buildERC3009Digest(params: {
  domainSeparator: Hex;
  from: `0x${string}`;
  to: `0x${string}`;
  value: bigint;
  validAfter: bigint;
  validBefore: bigint;
  nonce: Hex;
}): Hex {
  const structHash = keccak256(
    encodeAbiParameters(
      [
        { type: "bytes32" }, // typehash
        { type: "address" }, // from
        { type: "address" }, // to
        { type: "uint256" }, // value
        { type: "uint256" }, // validAfter
        { type: "uint256" }, // validBefore
        { type: "bytes32" }, // nonce
      ],
      [
        RECEIVE_WITH_AUTHORIZATION_TYPEHASH,
        params.from,
        params.to,
        params.value,
        params.validAfter,
        params.validBefore,
        params.nonce,
      ],
    ),
  );

  // \x19\x01 prefix as per EIP-712
  return keccak256(concat(["0x1901", params.domainSeparator, structHash]));
}

async function main() {
  console.log(`Using account: ${account.address}\n`);

  const selectedChains = parseSelectedChains();
  console.log(`Depositing with authorization on: ${selectedChains.join(", ")}\n`);

  for (const chainName of selectedChains) {
    const config = chainConfigs[chainName];

    const publicClient = createPublicClient({
      chain: config.chain,
      transport: http(),
    });

    const walletClient = createWalletClient({
      account,
      chain: config.chain,
      transport: http(),
    });

    const usdcContract = getContract({
      address: config.usdcAddress,
      abi: usdcAbi,
      client: publicClient,
    });

    const gatewayWallet = getContract({
      address: GATEWAY_WALLET_ADDRESS,
      abi: gatewayWalletAbi,
      client: { public: publicClient, wallet: walletClient },
    });

    console.log(`\n=== Processing ${chainName} ===`);

    // Check balance
    const balance = await usdcContract.read.balanceOf([account.address]);
    console.log(`Balance: ${formatUnits(balance, 6)} USDC`);

    if (balance < DEPOSIT_AMOUNT) {
      throw new Error(
        "Insufficient USDC balance. Please top up at https://faucet.circle.com",
      );
    }

    // Read the DOMAIN_SEPARATOR stored in the USDC contract.
    // This is the value USDC will use when it verifies our signature, so we
    // must use it (not reconstruct it) to guarantee the digests match.
    const domainSeparator = await usdcContract.read.DOMAIN_SEPARATOR();
    console.log(`USDC DOMAIN_SEPARATOR: ${domainSeparator}`);

    // --- Build the ERC-3009 authorization ---

    // A fresh random nonce for each authorization.
    // USDC tracks used nonces per (address, nonce) pair, so re-using a nonce
    // will cause the transaction to revert with "authorization is used or canceled".
    const nonce = ("0x" + randomBytes(32).toString("hex")) as Hex;

    const now = BigInt(Math.floor(Date.now() / 1000));
    const validAfter = 0n;                               // valid immediately
    const validBefore = now + BigInt(VALID_FOR_SECONDS); // expires in 30 min

    console.log(
      `Authorization window: now=${now} validAfter=${validAfter} validBefore=${validBefore}`,
    );

    // Compute the EIP-712 digest that USDC will ecrecover against.
    const digest = buildERC3009Digest({
      domainSeparator,
      from: account.address,
      to: GATEWAY_WALLET_ADDRESS, // GatewayWallet is where USDC goes
      value: DEPOSIT_AMOUNT,
      validAfter,
      validBefore,
      nonce,
    });

    // Sign the raw digest.
    // account.sign() returns the serialized signature as a Hex string:
    // r (32 bytes) || s (32 bytes) || v (1 byte) = 65 bytes total, 0x-prefixed.
    // v is 0x1b (27) or 0x1c (28) — FiatTokenV2 requires this classic format.
    const authorization = await account.sign({ hash: digest });
    console.log(`Signed ERC-3009 authorization: ${authorization.slice(0, 20)}...`);

    // Submit the depositWithAuthorization call.
    // The GatewayWallet contract calls usdc.transferWithAuthorization internally,
    // so USDC moves from our account to the GatewayWallet in the same transaction.
    console.log(
      `Depositing ${formatUnits(DEPOSIT_AMOUNT, 6)} USDC via depositWithAuthorization...`,
    );
    const depositTx = await gatewayWallet.write.depositWithAuthorization([
      config.usdcAddress,
      account.address,   // from — must match the ERC-3009 signer
      DEPOSIT_AMOUNT,
      validAfter,
      validBefore,
      nonce,
      authorization,
    ]);

    const receipt = await publicClient.waitForTransactionReceipt({ hash: depositTx });
    console.log(`Done on ${chainName}. tx: ${depositTx} (block ${receipt.blockNumber})`);
  }
}

main().catch((error) => {
  console.error("\nError:", error);
  process.exit(1);
});
