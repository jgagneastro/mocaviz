// The host-only cookies stay in the browser's cookie jar. Only a one-way
// challenge goes to MOCAdb, in the body of a request from this origin.
(() => {
  "use strict";
  const challenge = document.currentScript.dataset.challenge;
  const status = async () => {
    const response = await fetch("/api/session/status", {
      credentials: "same-origin", cache: "no-store", redirect: "error"
    });
    if (!response.ok) throw new Error("Session unavailable");
    return response.json();
  };
  async function link() {
    const response = await fetch("https://mocadb.ca/api/dataviz/bind", {
      method: "POST", credentials: "include", redirect: "error", cache: "no-store",
      referrerPolicy: "no-referrer", body: new URLSearchParams({challenge})
    });
    if (!response.ok) throw new Error("Link unavailable");
    const {linked} = await response.json();
    // Avoid a reload loop when cookies are disabled, or a stale hint outlives login.
    const current = await status();
    if (current.linking || current.active !== linked) throw new Error("Cookie unavailable");
    location.reload();
  }
  if (challenge) {
    link().catch(() => {
      document.querySelector('[role="status"]').textContent = document.documentElement.lang === "fr"
        ? "Connexion à MOCAdb impossible. Vérifiez les témoins du site, puis rechargez la page."
        : "Could not connect to MOCAdb. Check site cookies and reload this page.";
    });
    return;
  }
  // An already open tab may regain focus after sign-in or logout in another tab.
  const signedIn = document.documentElement.hasAttribute("data-moca-session");
  async function refresh() {
    try {
      const current = await status();
      if (current.linking || current.active !== signedIn) location.reload();
    } catch {
      if (signedIn) location.reload();
    }
  }
  window.addEventListener("pageshow", event => { if (event.persisted) refresh(); });
  document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });
})();
