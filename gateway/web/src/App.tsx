import { useState } from "react";
import { BalanceSidePanel } from "./components/BalanceSidePanel";
import { DepositView } from "./views/DepositView";
import { WithdrawView } from "./views/WithdrawView";
import { TransferView } from "./views/TransferView";

export type ViewType = "deposit" | "withdraw" | "transfer";

function App() {
  const [currentView, setCurrentView] = useState<ViewType>("deposit");

  return (
    <div className="app-container">
      <BalanceSidePanel />

      <main className="main-content">
        <header className="header glass-panel">
          <div className="tabs">
            <button
              className={`tab-btn ${currentView === "deposit" ? "active" : ""}`}
              onClick={() => setCurrentView("deposit")}
            >
              Deposit
            </button>
            <button
              className={`tab-btn ${currentView === "withdraw" ? "active" : ""}`}
              onClick={() => setCurrentView("withdraw")}
            >
              Withdraw
            </button>
            <button
              className={`tab-btn ${currentView === "transfer" ? "active" : ""}`}
              onClick={() => setCurrentView("transfer")}
            >
              Transfer
            </button>
          </div>

          <div className="user-area">
            {/* Quick status or global wallet actions could go here */}
          </div>
        </header>

        <div className="view-container glass-panel">
          {currentView === "deposit" ? (
            <DepositView />
          ) : currentView === "withdraw" ? (
            <WithdrawView />
          ) : (
            <TransferView />
          )}
        </div>
      </main>
    </div>
  );
}

export default App;
