import { logAllBalances } from "./balance-utils.js";

async function main() {
  await logAllBalances("CURRENT BALANCES");
}

main().catch((error) => {
  console.error("\nError:", error);
  process.exit(1);
});
