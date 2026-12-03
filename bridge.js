// Only status and an explicitly entered app ID cross between the popup and the page.
(() => {
  "use strict";
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.id !== chrome.runtime.id) return;
    if (message?.type !== "catalog-status" && message?.type !== "catalog-lookup") return;
    let answer = null;
    function receive(event) {
      try { answer = JSON.parse(event.detail); } catch { /* Ignore unrelated page events. */ }
    }
    document.addEventListener("agent-app-finder:reply", receive);
    try {
      const body = {type: message.type};
      if (message.type === "catalog-lookup") body.appId = message.appId;
      document.dispatchEvent(new CustomEvent("agent-app-finder:query", {detail: JSON.stringify(body)}));
    } finally {
      document.removeEventListener("agent-app-finder:reply", receive);
    }
    respond(answer);
  });
})();
