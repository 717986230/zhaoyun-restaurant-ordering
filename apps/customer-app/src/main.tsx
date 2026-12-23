import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { LazyMotion } from "motion/react";
import { markPlatform } from "@zhaoyun/native-bridge";
import { reportClientErrors } from "@zhaoyun/api-client";
import { apiBaseUrl } from "./app/api";
import { App } from "./app/App";
import { applyColorScheme, storedColorScheme } from "./app/useColorScheme";
import { cachedMenuSettings } from "./app/useCatalog";
import { ErrorBoundary } from "./components/ErrorBoundary";
import "../../../src/styles.css";
import "../../../src/member-tier.css";

// The menu renders with just the lightweight `m` component; the full motion
// feature set loads as its own chunk right after first paint (app/motionFeatures).
const loadMotionFeatures = () => import("./app/motionFeatures").then((mod) => mod.default);

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { refetchOnWindowFocus: false, retry: 1 },
    mutations: { retry: 0 }
  }
});

const platform = markPlatform();
// The menu opens without a signal too (public/sw.js). Not in the tablet app,
// which carries its files with it, nor on the dev server, whose files change under it.
if (platform === "web" && import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => { navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => {}); });
}
// A crash on a guest's phone reaches the server's log, not only the phone.
const reportError = reportClientErrors("menu", apiBaseUrl);
// Before the first render, so a guest who picked light never sees a dark flash.
applyColorScheme(storedColorScheme() ?? cachedMenuSettings()?.defaultScheme ?? "dark");

// The opening mark (index.html) names the restaurant; fill it from the last
// menu settings this phone saw, so a returning guest sees the name at once.
const cachedName = cachedMenuSettings()?.restaurantName;
if (cachedName) { const w = document.getElementById("zy-word"); if (w) w.textContent = cachedName; }

// The brand mark plays in full once per visit; a guest who has already seen it
// in this tab (reload, coming back from the QR scanner) goes straight to the menu.
try {
  const splash = document.getElementById("zy-splash");
  if (sessionStorage.getItem("zy_splash_seen")) splash?.classList.add("zy-quick");
  else sessionStorage.setItem("zy_splash_seen", "1");
} catch { /* storage blocked: the mark just plays every time */ }

const root = document.getElementById("app");
if (!root) throw new Error("Customer app root was not found");

createRoot(root).render(<StrictMode><ErrorBoundary onError={reportError}><QueryClientProvider client={queryClient}><LazyMotion features={loadMotionFeatures} strict><App /></LazyMotion></QueryClientProvider></ErrorBoundary></StrictMode>);
