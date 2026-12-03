(() => {
  "use strict";
  const origin = "https://chatgpt.com";
  const directoryPaths = new Set(["/backend-api/ps/plugins/search", "/backend-api/plugins/search"]);
  const browsePath = "/backend-api/hermes/apps/browse";
  const contentPath = "/backend-api/hermes/apps/content";
  const availabilityPath = "/backend-api/apps/availability";
  const agentPolicyPath = "/backend-api/aip/connectors/product_specific?purpose=hermes";
  const sectionNames = ["recommended_apps", "workspace_apps", "public_apps"];
  const nativeFetch = window.fetch.bind(window);
  const pin = globalThis.agentAppFinderPin;
  let currentPath = location.pathname;
  let mainDirectory = null;
  let workspaceDirectory = null;
  let builderStatus = null;
  let browseCount = null;
  let pendingBrowse = null;
  let browseDetail = "";

  function inStudio() {
    return location.origin === origin && /^\/agents\/studio(?:\/|$)/.test(location.pathname);
  }

  function syncLocation() {
    if (currentPath === location.pathname) return;
    currentPath = location.pathname;
    mainDirectory = workspaceDirectory = pendingBrowse = builderStatus = null;
    browseCount = null;
    browseDetail = "";
  }

  function getStatus() {
    const directory = mainDirectory || workspaceDirectory || builderStatus;
    const status = directory ? {...directory} : {
      state: browseCount === null ? "idle" : "unchanged",
      firstCount: null, totalCount: null,
      detail: browseCount === null ? "Open Browse apps to load the app directory." : ""
    };
    if (browseDetail) status.detail = [status.detail, browseDetail].filter(Boolean).join(" ");
    status.lookupDetail = pin.getDetail();
    return status;
  }

  document.addEventListener("agent-app-finder:query", event => {
    syncLocation();
    if (!inStudio() || typeof event.detail !== "string") return;
    let message;
    try { message = JSON.parse(event.detail); } catch { return; }
    let answer;
    if (message?.type === "catalog-status") answer = getStatus();
    else if (message?.type === "catalog-lookup") answer = pin.queue(message.appId);
    else return;
    document.dispatchEvent(new CustomEvent("agent-app-finder:reply", {detail: JSON.stringify(answer)}));
  });

  function jsonResponse(original, data) {
    const headers = new Headers(original.headers);
    headers.delete("content-length");
    headers.delete("content-encoding");
    const result = new Response(JSON.stringify(data), {
      status: original.status, statusText: original.statusText, headers
    });
    for (const property of ["url", "type", "redirected"]) {
      Object.defineProperty(result, property, {value: original[property]});
    }
    return result;
  }

  // Reuse only the initiating same-origin catalog request's context. Every
  // follow-up uses a fixed route or changes only the native pagination parameter.
  async function readJson(request, url, options = {}) {
    const follow = new Request(url, request);
    const response = await nativeFetch(follow, {...options, redirect: "error"});
    if (!response.ok) throw new Error("HTTP " + response.status);
    return response.json();
  }

  function lookupApps(request, path, ids) {
    const headers = new Headers(request.headers);
    headers.set("content-type", "application/json");
    if (path === availabilityPath) headers.set("OAI-Product-Sku", "HERMES");
    return readJson(request, origin + path, {
      method: "POST", headers, body: JSON.stringify({app_ids: ids})
    });
  }

  function hasSections(data) {
    return sectionNames.every(key => Array.isArray(data?.[key]));
  }

  function nextToken(data) {
    const token = data.pagination?.next_page_token;
    return typeof token === "string" && token.length > 0 ? token : null;
  }

  async function expandBrowse(original, request, route) {
    const data = await original.clone().json();
    if (!hasSections(data) || route !== location.pathname) return original;
    const sections = sectionNames.map(key => new Set(data[key].map(row => row?.id)));
    const seenTokens = new Set();
    const firstCount = new Set(sections.flatMap(set => [...set])).size;
    let token = nextToken(data);
    let changed = false;
    let interrupted = false;
    while (token) {
      if (route !== location.pathname || request.signal.aborted) return original;
      if (seenTokens.has(token)) { interrupted = true; break; }
      seenTokens.add(token);
      const url = new URL(request.url);
      url.searchParams.set("pageToken", token);
      try {
        const page = await readJson(request, url);
        if (!hasSections(page)) { interrupted = true; break; }
        for (const [i, key] of sectionNames.entries()) {
          for (const row of page[key]) {
            if (!row?.id || sections[i].has(row.id)) continue;
            sections[i].add(row.id);
            data[key].push(row);
          }
        }
        data.pagination = page.pagination;
        changed = true;
        token = nextToken(page);
      } catch { interrupted = true; break; }
    }
    if (route !== location.pathname) return original;
    browseCount = new Set(sections.flatMap(set => [...set])).size;
    browseDetail = "Builder supplied " + browseCount.toLocaleString() + " distinct app IDs" +
      (browseCount > firstCount ? " across multiple browse pages." : " in its browse list.") +
      (interrupted ? " A further browse page could not be loaded." : "");
    let policyRead;
    function getAgentPolicy() {
      if (policyRead) return policyRead;
      const headers = new Headers(request.headers);
      headers.set("OAI-Product-Sku", "ADMIN_SETTING");
      policyRead = readJson(request, origin + agentPolicyPath, {headers}).catch(() => null);
      return policyRead;
    }
    const initialIds = new Set(sectionNames.flatMap(key => data[key].map(row => row.id)));
    const progress = {state: "loading", firstCount: initialIds.size, totalCount: initialIds.size,
      detail: "Checking the workspace agent app directory."};
    builderStatus = progress;
    const policy = await getAgentPolicy();
    const allConnectors = Array.isArray(policy?.connectors) ? policy.connectors : [];
    const byId = new Map(allConnectors.filter(c => c && typeof c.id === "string").map(c => [c.id, c]));
    const missing = [...byId.values()].filter(c => !initialIds.has(c.id) && c.status === "ENABLED" &&
      !c.disabled_reason && c.disabled_by_admin !== true);
    let added = 0;
    let batchFailed = false;
    for (let start = 0; start < missing.length; start += 50) {
      if (route !== location.pathname || request.signal.aborted) return original;
      const ids = missing.slice(start, start + 50).map(c => c.id);
      try {
        const [content, availability] = await Promise.all([
          lookupApps(request, contentPath, ids), lookupApps(request, availabilityPath, ids)
        ]);
        if (!Array.isArray(content?.apps) || !Array.isArray(availability?.apps)) { batchFailed = true; break; }
        const availabilityById = new Map(availability.apps.map(a => [a.id, a]));
        for (const app of content.apps) {
          if (!ids.includes(app.id) || initialIds.has(app.id) || content.missing_app_ids?.includes(app.id)) continue;
          const entry = pin.makeBrowseEntry(app, availabilityById.get(app.id), byId.get(app.id));
          if (!entry) continue;
          data[entry.section].push(entry.row);
          initialIds.add(app.id);
          added++;
        }
        progress.totalCount = initialIds.size;
      } catch { batchFailed = true; break; }
    }
    const pinned = await pin.applyBrowse(data,
      id => lookupApps(request, contentPath, [id]),
      id => lookupApps(request, availabilityPath, [id]),
      getAgentPolicy, async (id, name) => {
        const searchUrl = new URL("/backend-api/ps/plugins/search", origin);
        searchUrl.searchParams.set("q", name);
        searchUrl.searchParams.set("limit", "100");
        const result = await readJson(request, searchUrl);
        const matches = Array.isArray(result?.plugins) ? result.plugins.filter(p => includesApp(p, id)) : [];
        return matches.length > 0 && matches.every(p => p.status === "ENABLED" && !p.is_template &&
          !p.disabled_reason && p.disabled_by_admin !== true && ["AVAILABLE", "INSTALLED", "PREINSTALLED", "AUTO_INSTALL"]
            .includes(p.installation_policy) && (p.scope === "WORKSPACE" || (p.scope === "GLOBAL" && p.discoverability === "LISTED")));
      });
    if (route !== location.pathname) return original;
    const finalCount = new Set(sectionNames.flatMap(key => data[key].map(row => row.id))).size;
    progress.firstCount = firstCount;
    progress.totalCount = finalCount;
    progress.state = interrupted || batchFailed ? "partial" : finalCount > firstCount ? "expanded" : "unchanged";
    progress.detail = batchFailed ? "A workspace directory lookup did not complete." :
      !Array.isArray(policy?.connectors) ? "The workspace agent directory was unavailable for this account." :
      added ? "Loaded " + added.toLocaleString() + " additional workspace app" + (added === 1 ? "." : "s.") :
      "Checked the workspace agent directory (" + byId.size.toLocaleString() + " app IDs).";
    return pinned || changed || added ? jsonResponse(original, data) : original;
  }

  function includesApp(plugin, id) {
    return plugin.connector_id === id || plugin.canonical_app_id === id ||
      plugin.release?.app_ids?.includes(id) ||
      (Array.isArray(plugin.apps) && plugin.apps.some(app => app?.id === id));
  }

  async function expandDirectory(original, request, status, route) {
    const data = await original.clone().json();
    if (!Array.isArray(data?.plugins) || !data.plugins.every(p => typeof p?.id === "string")) {
      status.state = "unsupported";
      status.detail = "ChatGPT returned an unrecognized directory format.";
      return original;
    }
    const records = new Map(data.plugins.map(p => [p.id, p]));
    const seenTokens = new Set();
    status.firstCount = status.totalCount = records.size;
    let token = nextToken(data);
    let lastPage = data;
    let issue = "";
    while (token) {
      if (route !== location.pathname || request.signal.aborted) return original;
      if (seenTokens.has(token)) { issue = "ChatGPT repeated a page token."; break; }
      seenTokens.add(token);
      const url = new URL(request.url);
      url.searchParams.set("pageToken", token);
      try {
        const page = await readJson(request, url);
        if (!Array.isArray(page?.plugins) || !page.plugins.every(p => typeof p?.id === "string")) {
          issue = "The next directory page used an unrecognized format."; break;
        }
        for (const plugin of page.plugins) records.set(plugin.id, plugin);
        status.totalCount = records.size;
        status.detail = "Loading directory page " + (seenTokens.size + 1) + ".";
        lastPage = page;
        token = nextToken(page);
      } catch (error) {
        issue = "The next directory page could not be loaded" +
          (/^HTTP \d{3}$/.test(error.message) ? " (" + error.message + ")." : ".");
        break;
      }
    }
    // Some workspaces omit an exact app on the unfiltered directory call but
    // return it for a name search. Only merge a server-issued matching record.
    if (pendingBrowse) await pendingBrowse.catch(() => {});
    if (route !== location.pathname || request.signal.aborted) return original;
    const match = pin.getMatch();
    if (match && ![...records.values()].some(p => includesApp(p, match.id))) {
      const url = new URL(request.url);
      url.searchParams.set("q", match.name);
      try {
        const found = await readJson(request, url);
        if (Array.isArray(found?.plugins)) {
          for (const p of found.plugins) if (p?.id && includesApp(p, match.id)) records.set(p.id, p);
        }
      } catch { /* The full default list remains usable. */ }
    }
    status.totalCount = records.size;
    const gained = records.size > status.firstCount;
    status.state = issue ? "partial" : gained ? "expanded" : "unchanged";
    status.detail = issue || (gained ?
      "Additional directory entries were supplied to the native picker." :
      "ChatGPT supplied no additional directory entries for this list.");
    if (lastPage === data && !gained) return original;
    return jsonResponse(original, {...data, plugins: [...records.values()], pagination: lastPage.pagination});
  }

  window.fetch = function fetch(input, init) {
    syncLocation();
    if (!inStudio()) return nativeFetch(input, init);
    let url;
    try { url = new URL(input instanceof Request ? input.url : input, location.href); }
    catch { return nativeFetch(input, init); }
    const method = (init?.method || (input instanceof Request ? input.method : "GET")).toUpperCase();
    if (url.origin !== origin || method !== "GET" || url.searchParams.has("pageToken")) return nativeFetch(input, init);
    const directory = directoryPaths.has(url.pathname) && !url.searchParams.get("q")?.trim();
    if (!directory && url.pathname !== browsePath) return nativeFetch(input, init);
    const request = new Request(input instanceof Request ? input : url, init);
    const route = location.pathname;
    const status = {state: "loading", firstCount: null, totalCount: null, detail: "Reading the first directory page."};
    if (directory) {
      if (url.searchParams.get("scope") === "WORKSPACE") workspaceDirectory = status;
      else mainDirectory = status;
    }
    const handled = nativeFetch(request).then(async original => {
      if (!original.ok) {
        status.state = "partial";
        status.detail = "ChatGPT returned HTTP " + original.status + " for this request.";
        return original;
      }
      try {
        return directory ? await expandDirectory(original, request, status, route) :
          await expandBrowse(original, request, route);
      } catch {
        status.state = "unsupported";
        status.detail = "The original catalog was passed to the builder.";
        return original;
      }
    }, error => {
      status.state = "partial";
      status.detail = "ChatGPT did not complete the catalog request.";
      throw error;
    });
    if (!directory) {
      pendingBrowse = handled;
      const clear = () => { if (pendingBrowse === handled) pendingBrowse = null; };
      handled.then(clear, clear);
    }
    return handled;
  };
})();
