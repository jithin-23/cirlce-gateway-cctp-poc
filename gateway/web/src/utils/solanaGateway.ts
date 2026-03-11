import {
  Connection,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
} from "@solana/web3.js";

// ─── Program IDs (Devnet) ─────────────────────────────────────────────────────

export const GATEWAY_WALLET_PROGRAM_ID = new PublicKey(
  "GATEwdfmYNELfp5wDmmR6noSr2vHnAfBPMm2PvCzX5vu",
);

// ─── Token Constants ──────────────────────────────────────────────────────────

/** Circle USDC on Solana Devnet */
export const USDC_MINT_DEVNET = new PublicKey(
  "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
);

export const TOKEN_PROGRAM_ID = new PublicKey(
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
);

const ASSOCIATED_TOKEN_PROGRAM_ID = new PublicKey(
  "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJe1bwW",
);

// ─── Instruction Discriminators ───────────────────────────────────────────────
// This program uses a custom 2-byte discriminator scheme [22, index],
// NOT the standard Anchor SHA-256 discriminators.
//
// Verified from the on-chain IDL at G4heKLn6jDXpHjC1SZH9dpqTYcmtREQW5gwKzknqUshS

const DISC = {
  deposit:              Buffer.from([22, 0]),
  withdraw:             Buffer.from([22, 3]),
  initiate_withdrawal:  Buffer.from([22, 4]),
} as const;

// ─── Token Utilities ──────────────────────────────────────────────────────────

/** Derive the Associated Token Account address for a given mint and owner. */
export function getAssociatedTokenAddress(
  mint: PublicKey,
  owner: PublicKey,
): PublicKey {
  const [ata] = PublicKey.findProgramAddressSync(
    [owner.toBuffer(), TOKEN_PROGRAM_ID.toBuffer(), mint.toBuffer()],
    ASSOCIATED_TOKEN_PROGRAM_ID,
  );
  return ata;
}

// ─── PDA Derivations ──────────────────────────────────────────────────────────
// Seeds verified from on-chain IDL:
//   gateway_wallet config  → ["gateway_wallet"]
//   custody token account  → ["gateway_wallet_custody", mint]
//   deposit                → ["gateway_deposit", mint, depositor]  ← mint FIRST
//   denylist               → ["denylist", address]
//   event authority        → ["__event_authority"]

export function getGatewayWalletConfigPDA(): PublicKey {
  const [pda] = PublicKey.findProgramAddressSync(
    [Buffer.from("gateway_wallet")],
    GATEWAY_WALLET_PROGRAM_ID,
  );
  return pda;
}

export function getCustodyTokenAccountPDA(tokenMint: PublicKey): PublicKey {
  const [pda] = PublicKey.findProgramAddressSync(
    [Buffer.from("gateway_wallet_custody"), tokenMint.toBuffer()],
    GATEWAY_WALLET_PROGRAM_ID,
  );
  return pda;
}

/**
 * GatewayDeposit PDA — note: mint comes BEFORE depositor in the seeds.
 */
export function getGatewayDepositPDA(
  depositor: PublicKey,
  tokenMint: PublicKey,
): PublicKey {
  const [pda] = PublicKey.findProgramAddressSync(
    [Buffer.from("gateway_deposit"), tokenMint.toBuffer(), depositor.toBuffer()],
    GATEWAY_WALLET_PROGRAM_ID,
  );
  return pda;
}

export function getDenylistPDA(address: PublicKey): PublicKey {
  const [pda] = PublicKey.findProgramAddressSync(
    [Buffer.from("denylist"), address.toBuffer()],
    GATEWAY_WALLET_PROGRAM_ID,
  );
  return pda;
}

/** Standard Anchor CPI event-authority PDA. */
export function getEventAuthorityPDA(): PublicKey {
  const [pda] = PublicKey.findProgramAddressSync(
    [Buffer.from("__event_authority")],
    GATEWAY_WALLET_PROGRAM_ID,
  );
  return pda;
}

// ─── Balance Fetching ─────────────────────────────────────────────────────────

export interface GatewayDepositBalance {
  available: bigint;
  /** Amount queued for withdrawal (delay period may still be active). */
  withdrawing: bigint;
  /** Amount that can be claimed right now (delay has passed). */
  withdrawable: bigint;
}

/**
 * Read the GatewayDeposit PDA and return parsed balances.
 *
 * Account discriminator is 2 bytes [21, 1] (custom scheme, not 8-byte SHA256).
 *
 * Borsh layout:
 *   discriminator (2)  bump (1)  depositor (32)  token_mint (32)
 *   available_amount (8)  withdrawing_amount (8)  withdrawal_block (8)
 *
 * Byte offsets:
 *   discriminator   0..2
 *   bump            2
 *   depositor       3..35
 *   token_mint      35..67
 *   available       67..75
 *   withdrawing     75..83
 *   withdrawal_block 83..91
 */
export async function fetchGatewayDepositBalance(
  connection: Connection,
  depositor: PublicKey,
  tokenMint: PublicKey,
): Promise<GatewayDepositBalance> {
  const depositPDA = getGatewayDepositPDA(depositor, tokenMint);

  const [accountInfo, currentSlot] = await Promise.all([
    connection.getAccountInfo(depositPDA),
    connection.getSlot(),
  ]);

  if (!accountInfo || accountInfo.data.length < 91) {
    return { available: 0n, withdrawing: 0n, withdrawable: 0n };
  }

  const view = new DataView(
    accountInfo.data.buffer,
    accountInfo.data.byteOffset,
  );
  const available     = view.getBigUint64(67, true);
  const withdrawing   = view.getBigUint64(75, true);
  const withdrawalBlock = view.getBigUint64(83, true);

  const withdrawable =
    withdrawing > 0n && BigInt(currentSlot) >= withdrawalBlock
      ? withdrawing
      : 0n;

  return { available, withdrawing, withdrawable };
}

// ─── Instruction Builders ─────────────────────────────────────────────────────

/**
 * Build a `deposit` instruction.
 *
 * Account order (from IDL):
 *   payer (writable, signer), owner (signer), gateway_wallet,
 *   owner_token_account (writable), custody_token_account (writable),
 *   deposit (writable), depositor_denylist,
 *   token_program, system_program, event_authority, program
 *
 * Instruction data: [22, 0] + amount (u64 LE) = 10 bytes
 */
export function buildDepositInstruction(
  depositor: PublicKey,
  tokenMint: PublicKey,
  amount: bigint,
): TransactionInstruction {
  const data = Buffer.alloc(10);
  data[0] = 22;
  data[1] = 0;
  data.writeBigUInt64LE(amount, 2);

  const gatewayWallet       = getGatewayWalletConfigPDA();
  const depositPDA          = getGatewayDepositPDA(depositor, tokenMint);
  const custodyTokenAccount = getCustodyTokenAccountPDA(tokenMint);
  const ownerTokenAccount   = getAssociatedTokenAddress(tokenMint, depositor);
  const depositorDenylist   = getDenylistPDA(depositor);
  const eventAuthority      = getEventAuthorityPDA();

  return new TransactionInstruction({
    programId: GATEWAY_WALLET_PROGRAM_ID,
    keys: [
      { pubkey: depositor,            isSigner: true,  isWritable: true  }, // payer
      { pubkey: depositor,            isSigner: true,  isWritable: false }, // owner
      { pubkey: gatewayWallet,        isSigner: false, isWritable: false },
      { pubkey: ownerTokenAccount,    isSigner: false, isWritable: true  },
      { pubkey: custodyTokenAccount,  isSigner: false, isWritable: true  },
      { pubkey: depositPDA,           isSigner: false, isWritable: true  },
      { pubkey: depositorDenylist,    isSigner: false, isWritable: false },
      { pubkey: TOKEN_PROGRAM_ID,     isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: eventAuthority,       isSigner: false, isWritable: false },
      { pubkey: GATEWAY_WALLET_PROGRAM_ID, isSigner: false, isWritable: false },
    ],
    data,
  });
}

/**
 * Build an `initiateWithdrawal` instruction.
 *
 * Account order (from IDL):
 *   depositor (writable, signer), gateway_wallet,
 *   deposit (writable), event_authority, program
 *
 * Instruction data: [22, 4] + amount (u64 LE) = 10 bytes
 */
export function buildInitiateWithdrawalInstruction(
  depositor: PublicKey,
  tokenMint: PublicKey,
  amount: bigint,
): TransactionInstruction {
  const data = Buffer.alloc(10);
  data[0] = 22;
  data[1] = 4;
  data.writeBigUInt64LE(amount, 2);

  const gatewayWallet  = getGatewayWalletConfigPDA();
  const depositPDA     = getGatewayDepositPDA(depositor, tokenMint);
  const eventAuthority = getEventAuthorityPDA();

  return new TransactionInstruction({
    programId: GATEWAY_WALLET_PROGRAM_ID,
    keys: [
      { pubkey: depositor,            isSigner: true,  isWritable: true  },
      { pubkey: gatewayWallet,        isSigner: false, isWritable: false },
      { pubkey: depositPDA,           isSigner: false, isWritable: true  },
      { pubkey: eventAuthority,       isSigner: false, isWritable: false },
      { pubkey: GATEWAY_WALLET_PROGRAM_ID, isSigner: false, isWritable: false },
    ],
    data,
  });
}

/**
 * Build a `withdraw` instruction.
 *
 * Withdraws the full withdrawable amount. No amount argument.
 *
 * Account order (from IDL):
 *   depositor (writable, signer), gateway_wallet,
 *   custody_token_account (writable), depositor_token_account (writable),
 *   deposit (writable), token_program, event_authority, program
 *
 * Instruction data: [22, 3] = 2 bytes (no args)
 */
export function buildWithdrawInstruction(
  depositor: PublicKey,
  tokenMint: PublicKey,
): TransactionInstruction {
  const gatewayWallet         = getGatewayWalletConfigPDA();
  const depositPDA            = getGatewayDepositPDA(depositor, tokenMint);
  const custodyTokenAccount   = getCustodyTokenAccountPDA(tokenMint);
  const depositorTokenAccount = getAssociatedTokenAddress(tokenMint, depositor);
  const eventAuthority        = getEventAuthorityPDA();

  return new TransactionInstruction({
    programId: GATEWAY_WALLET_PROGRAM_ID,
    keys: [
      { pubkey: depositor,              isSigner: true,  isWritable: true  },
      { pubkey: gatewayWallet,          isSigner: false, isWritable: false },
      { pubkey: custodyTokenAccount,    isSigner: false, isWritable: true  },
      { pubkey: depositorTokenAccount,  isSigner: false, isWritable: true  },
      { pubkey: depositPDA,             isSigner: false, isWritable: true  },
      { pubkey: TOKEN_PROGRAM_ID,       isSigner: false, isWritable: false },
      { pubkey: eventAuthority,         isSigner: false, isWritable: false },
      { pubkey: GATEWAY_WALLET_PROGRAM_ID, isSigner: false, isWritable: false },
    ],
    data: Buffer.from(DISC.withdraw),
  });
}
