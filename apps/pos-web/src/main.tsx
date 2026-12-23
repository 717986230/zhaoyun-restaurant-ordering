import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { reportClientErrors } from "@zhaoyun/api-client";
import { api, App } from "./App";
import "../../../src/pos.css";
import "../../../src/popup.css";
import "../../../src/member-tier.css";

// A crash on a waiter's tablet reaches the server's log.
reportClientErrors("pos", () => api.baseUrl);

// The till opens without a signal too (public/sw.js): a tablet that reloads while the
// wifi is down still gets its page. Not in the tablet app (its files travel with it),
// nor on the dev server, whose files change under it.
const native = (window as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.() === true;
if (!native && import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => { navigator.serviceWorker.register("/sw.js").catch(() => {}); });
}

const root = document.getElementById("posApp");
if (!root) throw new Error("POS app root was not found");
createRoot(root).render(<StrictMode><App /></StrictMode>);
