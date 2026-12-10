"use client";

import "@rainbow-me/rainbowkit/styles.css";
import { RainbowKitProvider, darkTheme, lightTheme } from "@rainbow-me/rainbowkit";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { WagmiProvider } from "wagmi";
import { ToastProvider } from "@/components/Toast";
import { NetworkProvider, useNetwork } from "@/lib/network";
import { useTheme } from "@/lib/use-theme";
import { wagmiConfig } from "@/lib/wagmi";

// The wallet modal draws its own UI, so it is given matching palettes (the same accents as --brand / --on-brand in globals.css).
const light = lightTheme({ accentColor: "#0b6b5c", accentColorForeground: "#ffffff", borderRadius: "medium" });
const dark = darkTheme({ accentColor: "#23a18a", accentColorForeground: "#04211b", borderRadius: "medium", overlayBlur: "small" });

/** Connect the wallet straight to the network picked in the header, not always the first one. */
function RainbowKit({ children }: { children: ReactNode }) {
  const { net } = useNetwork();
  const mode = useTheme();
  return (
    <RainbowKitProvider initialChain={net.chain} locale="en-US" theme={mode === "dark" ? dark : light} appInfo={{ appName: "Reversa" }}>
      {children}
    </RainbowKitProvider>
  );
}

export function Providers({ children }: { children: ReactNode }) {
  const [queryClient] = useState(() => new QueryClient());
  return (
    <WagmiProvider config={wagmiConfig}>
      <QueryClientProvider client={queryClient}>
        <NetworkProvider>
          <RainbowKit>
            <ToastProvider>{children}</ToastProvider>
          </RainbowKit>
        </NetworkProvider>
      </QueryClientProvider>
    </WagmiProvider>
  );
}
