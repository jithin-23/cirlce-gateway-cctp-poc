import {
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  sendAndConfirmTransaction,
  LAMPORTS_PER_SOL,
} from "@solana/web3.js";
import bs58 from "bs58";

// =======================
// CONFIG
// =======================
const RPC_URL = "https://api.devnet.solana.com";

// base58-encoded 64-byte secret key
const PRIVATE_KEY_BASE58 = process.env.PRIVATE_KEY!;
const RECIPIENT_PUBKEY = new PublicKey(
  "RECIPIENT_PUBLIC_KEY_HERE"
);

// =======================
// MAIN
// =======================
(async () => {
  // 1️⃣ Create connection
  const connection = new Connection(RPC_URL, "confirmed");

  // 2️⃣ Load sender keypair
  const secretKey = bs58.decode(PRIVATE_KEY_BASE58);

  if (secretKey.length !== 64) {
    throw new Error("Invalid private key length. Expected 64 bytes.");
  }

  const sender = Keypair.fromSecretKey(secretKey);

  console.log("Sender:", sender.publicKey.toBase58());

  // 3️⃣ (Optional but recommended) Check recipient exists
  const recipientInfo = await connection.getAccountInfo(RECIPIENT_PUBKEY);

  if (!recipientInfo) {
    throw new Error(
      "Recipient system account does not exist. Transfer will fail."
    );
  }

  // 4️⃣ Create transfer instruction
  const transferIx = SystemProgram.transfer({
    fromPubkey: sender.publicKey,
    toPubkey: RECIPIENT_PUBKEY,
    lamports: 0.01 * LAMPORTS_PER_SOL,
  });

  // 5️⃣ Build transaction
  const tx = new Transaction().add(transferIx);

  // 6️⃣ Send + confirm
  const sig = await sendAndConfirmTransaction(
    connection,
    tx,
    [sender]
  );

  console.log("Transaction signature:", sig);
})();
