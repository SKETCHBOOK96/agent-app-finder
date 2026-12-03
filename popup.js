"use strict";

const titles = {
  idle: "Waiting for the app catalog",
  loading: "Loading the app catalog…",
  expanded: "App directory expanded",
  partial: "Some catalog pages are missing",
  unchanged: "Catalog checked",
  unsupported: "Catalog could not be expanded"
};

const title = document.getElementById("state");
const detail = document.getElementById("detail");
const counts = document.getElementById("counts");
const nextStep = document.getElementById("next-step");
const refresh = document.getElementById("refresh");
const reload = document.getElementById("reload");
const reloadHint = document.getElementById("reload-hint");
const lookup = document.getElementById("lookup");
const appIdInput = document.getElementById("app-id");
const queueId = document.getElementById("queue-id");
const lookupResult = document.getElementById("lookup-result");
let builderTabId;
let pollTimer;
let lookupSubmitted = false;

function isBuilder(tab) {
  if (!Number.isInteger(tab?.id) || !tab.url) return false;
  const url = new URL(tab.url);
  return url.origin === "https://chatgpt.com" && /^\/agents\/studio(?:\/|$)/.test(url.pathname);
}

function showCount(id, value) {
  const row = document.getElementById(id);
  const valid = Number.isSafeInteger(value) && value >= 0;
  row.hidden = !valid;
  row.querySelector("dd").textContent = valid ? value.toLocaleString() : "";
  return valid;
}

function showStatus(heading, description, guidance = "", firstCount = null, totalCount = null) {
  title.textContent = heading;
  detail.textContent = description;
  nextStep.textContent = guidance;
  nextStep.hidden = !guidance;
  const hasFirst = showCount("first-count", firstCount);
  const hasTotal = showCount("total-count", totalCount);
  counts.hidden = !hasFirst && !hasTotal;
}

function enableReload(enabled) {
  reload.hidden = !enabled;
  reloadHint.hidden = !enabled;
}

function builderUnavailable() {
  lookup.hidden = true;
  showStatus("Reload to start the extension",
    "The extension could not reach this tab. After reloading, open Browse apps.");
  enableReload(true);
}

async function activeTab() {
  const [tab] = await chrome.tabs.query({active: true, currentWindow: true});
  return tab;
}

async function checkStatus() {
  clearTimeout(pollTimer);
  refresh.disabled = true;
  try {
    const tab = await activeTab();
    if (!isBuilder(tab)) {
      builderTabId = undefined;
      lookup.hidden = true;
      refresh.hidden = true;
      enableReload(false);
      showStatus("Open a workspace agent",
        "Open a workspace agent in the ChatGPT builder, then choose Browse apps.");
      return;
    }
    if (builderTabId !== tab.id) {
      lookupSubmitted = false;
      lookupResult.textContent = "";
    }
    builderTabId = tab.id;
    refresh.hidden = false;
    const status = await chrome.tabs.sendMessage(tab.id, {type: "catalog-status"});
    if (!status || !Object.hasOwn(titles, status.state)) {
      builderUnavailable();
      return;
    }
    lookup.hidden = false;
    enableReload(true);
    let guidance = "";
    if (status.state === "idle") {
      guidance = "Save any edits and reload this builder tab if Browse apps was already open when you installed the extension.";
      reloadHint.hidden = true;
    } else if (status.state === "expanded" || status.state === "partial") {
      guidance = "Use Browse apps in the builder to find and add an app.";
    }
    showStatus(titles[status.state], String(status.detail || ""), guidance, status.firstCount, status.totalCount);
    if (!lookupSubmitted && typeof status.lookupDetail === "string") {
      lookupResult.textContent = status.lookupDetail;
    }
    if (status.state === "loading") pollTimer = setTimeout(checkStatus, 1000);
  } catch {
    if (Number.isInteger(builderTabId)) builderUnavailable();
    else {
      lookup.hidden = true;
      enableReload(false);
      showStatus("Could not check this tab", "Open the extension again from the agent builder.");
    }
  } finally {
    refresh.disabled = false;
  }
}

lookup.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (lookup.hidden || queueId.disabled) return;
  const appId = appIdInput.value.trim();
  lookupSubmitted = true;
  if (!/^[A-Za-z0-9_.:-]{1,200}$/.test(appId) || /^(?:https?|file|data|javascript):/i.test(appId)) {
    lookupResult.textContent = "Enter the app ID on its own, using up to 200 letters, numbers, underscores, dots, colons or hyphens.";
    appIdInput.focus();
    return;
  }
  const target = builderTabId;
  queueId.disabled = true;
  appIdInput.readOnly = true;
  lookupResult.textContent = "Queuing the ID…";
  try {
    const tab = await activeTab();
    if (tab?.id !== target || !isBuilder(tab)) {
      await checkStatus();
      return;
    }
    const reply = await chrome.tabs.sendMessage(target, {type: "catalog-lookup", appId});
    if (reply?.ok === true) {
      lookupResult.textContent = reply.detail || "ID queued. Save your edits and reload this builder tab to look up the app.";
    } else {
      lookupResult.textContent = reply?.detail || "The ID could not be queued. Open Browse apps and try again.";
    }
  } catch {
    lookupResult.textContent = "Could not reach the builder. Save any edits, reload the tab and try again.";
  } finally {
    queueId.disabled = false;
    appIdInput.readOnly = false;
  }
});

refresh.addEventListener("click", checkStatus);
reload.addEventListener("click", async () => {
  const target = builderTabId;
  reload.disabled = true;
  refresh.disabled = true;
  try {
    const tab = await activeTab();
    if (tab?.id !== target || !isBuilder(tab)) {
      await checkStatus();
      return;
    }
    await chrome.tabs.reload(target);
    window.close();
  } catch {
    showStatus("Reload the builder tab", "Save any edits, then use Chrome’s reload button and open Browse apps.");
  } finally {
    reload.disabled = false;
    refresh.disabled = false;
  }
});

checkStatus();
