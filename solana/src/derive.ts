const bs58 = require("bs58").default;
const { Keypair } = require("@solana/web3.js");

// Replace with your base58 private key string
const bs58PrivateKey = "5fjZCrG22txDe8XCBir7xixpH4mxPEfAi8y2mw4odiXjEHp4vB2AusSkwvHa1o3TyaBVfs1T721xs6Yzk5ckBhs1";

// Decode base58 → Uint8Array
const secretKey = bs58.decode(bs58PrivateKey);

// Create Keypair
const keypair = Keypair.fromSecretKey(secretKey);

// Get public key (wallet address)
const publicKey = keypair.publicKey.toBase58();

console.log("Wallet Address:", publicKey);