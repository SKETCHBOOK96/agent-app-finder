(() => {
  "use strict";

  const sections = ["recommended_apps", "public_apps", "workspace_apps"];
  let state;

  function currentKey() {
    const path = location.pathname;
    if (location.origin !== "https://chatgpt.com" || !/^\/agents\/studio(?:\/|$)/.test(path)) return null;
    return "agentAppFinder:exactId:" + path;
  }

  function validId(value) {
    return typeof value === "string" && /^[A-Za-z0-9_.:-]{1,200}$/.test(value)
      && !/^(?:https?|file|data|javascript):/i.test(value);
  }

  function context() {
    const key = currentKey();
    if (!key) return null;
    if (state?.key === key) return state;
    let saved;
    try {
      saved = sessionStorage.getItem(key);
    } catch {
      // A browser policy may block session storage.
    }
    const id = validId(saved) ? saved : null;
    state = {key, id, match: null, detail: id ? "Waiting for the builder’s app list to look up the saved ID." : ""};
    return state;
  }

  function queue(value) {
    const active = context();
    if (!active) return {ok: false, detail: "Open the workspace agent in the builder first."};
    const id = typeof value === "string" ? value.trim() : "";
    if (!validId(id)) return {ok: false, detail: "Enter the exact app ID on its own."};
    try {
      sessionStorage.setItem(active.key, id);
    } catch {
      return {ok: false, detail: "Chrome could not save this ID for the next builder reload."};
    }
    const detail = "ID saved for this agent. Save your edits, reload the tab and open Browse apps.";
    state = {key: active.key, id, match: null, detail};
    return {ok: true, detail};
  }

  function enabledInDirectory(app, availability) {
    return Boolean(app && availability && app.id === availability.id
      && typeof availability.installed === "boolean" && typeof availability.can_install === "boolean"
      && availability.available === true && availability.status === "ENABLED"
      && !availability.disabled_reason && !app.disabled_reason
      && app.disabled_by_admin !== true && availability.disabled_by_admin !== true
      && (app.status == null || app.status === "ENABLED"));
  }

  // The optional connector must come from the server's purpose=hermes list.
  // A general directory result cannot stand in for product membership.
  function makeBrowseEntry(app, availability, hermesConnector, exactInstalledMatch = false) {
    if (!enabledInDirectory(app, availability)
      || !validId(app.id) || typeof app.name !== "string" || !app.name.trim()) return null;
    if (hermesConnector && (hermesConnector.id !== app.id || hermesConnector.disabled_by_admin === true
      || hermesConnector.status !== "ENABLED" || hermesConnector.disabled_reason)) return null;
    if (app.disabled_by_admin !== false && !hermesConnector && !exactInstalledMatch) return null;
    const channel = app.distribution_channel ?? hermesConnector?.distribution_channel;
    if (hermesConnector?.distribution_channel && hermesConnector.distribution_channel !== channel) return null;
    const section = channel === "TENANT_CATALOG" ? "workspace_apps"
      : ["ECOSYSTEM_DIRECTORY", "DEFAULT_OAI_CATALOG"].includes(channel) ? "public_apps" : null;
    if (!section) return null;
    const row = {id: app.id, display_name: app.name};
    if (typeof app.disabled_by_admin === "boolean") row.disabled_by_admin = app.disabled_by_admin;
    if (typeof app.description === "string") row.subtitle = app.description;
    if (typeof app.logo_url === "string") row.logo_url = app.logo_url;
    if (typeof app.logo_url_dark === "string") row.logo_dark_url = app.logo_url_dark;
    if (typeof app.show_internal_badge === "boolean") row.show_internal_badge = app.show_internal_badge;
    return {section, row};
  }

  async function applyBrowse(data, lookupContent, lookupAvailable, lookupHermes, lookupPlugin) {
    const active = context();
    if (!active?.id) return false;
    const lookup = Symbol();
    active.lookup = lookup;
    active.match = null;
    if (!sections.every(key => Array.isArray(data?.[key]))) {
      active.detail = "The builder returned an unfamiliar app list, so the ID could not be checked.";
      return false;
    }

    // A real row retains every original field, including its workspace restrictions.
    let found;
    let disabled = false;
    let moved = false;
    for (const key of sections) {
      const rows = data[key];
      const index = rows.findIndex(row => row?.id === active.id);
      if (index < 0) continue;
      const row = rows[index];
      found ??= row;
      disabled ||= row.disabled_by_admin === true;
      if (index > 0) {
        rows.splice(index, 1);
        rows.unshift(row);
        moved = true;
      }
    }
    if (found) {
      const name = typeof found.display_name === "string" && found.display_name.trim() ? found.display_name : active.id;
      active.detail = disabled ? `Found “${name}”. Your workspace administrator has disabled this app.`
        : `Found “${name}” in the builder’s catalog. Search for that name in Browse apps.`;
      if (!disabled) active.match = {id: active.id, name};
      return moved;
    }

    active.detail = "Checking whether the builder recognises this ID…";
    let result;
    try {
      result = await lookupContent(active.id);
    } catch {
      if (context() === active && active.lookup === lookup) {
        active.detail = "The builder could not look up this ID. Reload to try again.";
      }
      return false;
    }
    if (context() !== active || active.lookup !== lookup) return false;
    if (!Array.isArray(result?.apps) || !Array.isArray(result?.missing_app_ids)) {
      active.detail = "The builder returned an unfamiliar response to the ID lookup.";
      return false;
    }
    const app = result.apps.find(entry => entry?.id === active.id);
    if (!app || result.missing_app_ids.includes(active.id)) {
      active.detail = "The builder did not return an app for that exact ID.";
      return false;
    }
    const name = typeof app.name === "string" && app.name.trim() ? app.name : active.id;
    if (app.disabled_by_admin === true) {
      active.detail = `The ID belongs to “${name}”. Your workspace administrator has disabled this app.`;
      return false;
    }
    active.detail = `The ID belongs to “${name}”. The builder did not include it in its browse list or confirm its eligibility for this agent.`;
    if (typeof lookupAvailable !== "function") return false;
    let availability;
    try {
      const answer = await lookupAvailable(active.id);
      if (context() !== active || active.lookup !== lookup) return false;
      availability = Array.isArray(answer?.apps) ? answer.apps.find(item => item?.id === active.id) : null;
    } catch {
      return false;
    }
    if (!availability) {
      active.detail = `The builder recognises “${name}”. The app-availability service returned no matching ID.`;
      return false;
    }
    let hermesConnector;
    let checkedPolicyList = false;
    if (enabledInDirectory(app, availability) && typeof lookupHermes === "function") {
      try {
        const answer = await lookupHermes(active.id);
        if (context() !== active || active.lookup !== lookup) return false;
        checkedPolicyList = Array.isArray(answer?.connectors);
        hermesConnector = checkedPolicyList ? answer.connectors.find(item => item?.id === active.id) : null;
      } catch {
        if (context() !== active || active.lookup !== lookup) return false;
      }
    }
    // The product-specific list supplements the public catalog. A manually
    // requested public/workspace app can also be independently identified in
    // the builder's signed-in plugin directory. Require an installed, enabled
    // account result in the HERMES context and keep all explicit deny signals.
    let exactInstalledMatch = false;
    if (!hermesConnector && checkedPolicyList && enabledInDirectory(app, availability)
      && availability.installed === true && typeof lookupPlugin === "function") {
      try {
        exactInstalledMatch = await lookupPlugin(active.id, name);
      } catch { /* Leave the native list intact if the directory is unavailable. */ }
      if (context() !== active || active.lookup !== lookup) return false;
    }
    const entry = makeBrowseEntry(app, availability, hermesConnector, exactInstalledMatch);
    if (entry) {
      data[entry.section].unshift(entry.row);
      active.match = {id: active.id, name};
      active.detail = `Found “${name}” by ID in the workspace directory. Search for “${name}” in Browse apps.`;
      return true;
    }
    if (hermesConnector?.disabled_by_admin === true || hermesConnector?.disabled_reason
      || (hermesConnector?.status && hermesConnector.status !== "ENABLED")) {
      active.detail = `The ID belongs to “${name}”. The workspace does not list this app as enabled for agents.`;
    } else if (enabledInDirectory(app, availability)) {
      active.detail = `Found “${name}” by ID in the workspace directory. The builder did not return the information needed to add it to this picker.`;
    } else if (availability.disabled_reason || availability.available === false || availability.status === "DISABLED_BY_ADMIN") {
      const reason = typeof availability.disabled_reason === "string" ? availability.disabled_reason.replaceAll("_", " ").toLowerCase() : "";
      active.detail = reason ? `The directory reports “${name}” as unavailable (${reason}).`
        : `The directory reports “${name}” as unavailable to this workspace account.`;
    }
    return false;
  }

  globalThis.agentAppFinderPin = Object.freeze({
    queue,
    applyBrowse,
    makeBrowseEntry,
    getDetail: () => context()?.detail ?? "",
    getMatch: () => {
      const match = context()?.match;
      return match ? {...match} : null;
    }
  });
})();
