import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import App from "./App.tsx";
import { EvmProvider } from "./providers/EvmProvider.tsx";
import { SolanaProvider } from "./providers/SolanaProvider.tsx";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <EvmProvider>
      <SolanaProvider>
        <App />
      </SolanaProvider>
    </EvmProvider>
  </StrictMode>,
);
