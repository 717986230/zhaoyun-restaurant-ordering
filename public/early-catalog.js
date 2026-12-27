// Starts the menu's request while the app's code is still downloading, so the
// phone is not idle on the server's answer after the code has arrived
// (app/useCatalog.ts picks the answer up). The menu is the same for every
// guest, so the request needs no table or guest token. Only where the app talks to its
// own origin: a device pointed at another server (zy_api_base) or the dev
// server (port 5173) asks normally, and so does a failed answer.
(function () {
  try {
    if (localStorage.getItem("zy_api_base") || location.port === "5173") return;
    var slug = (new URLSearchParams(location.search).get("restaurant") || sessionStorage.getItem("zy_restaurant") || "").toLowerCase();
    if (/^[a-z0-9][a-z0-9-]{2,63}$/.test(slug)) return; // another restaurant: the app asks for its menu itself
    window.__zyCatalog = fetch("/api/catalog").then(function (response) {
      if (!response.ok) throw new Error("catalog " + response.status);
      return response.json();
    });
    window.__zyCatalog.catch(function () {});
  } catch { /* the app asks for the menu itself */ }
})();
