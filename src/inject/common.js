// Runs in the page's MAIN world at document_start, before the other inject
// scripts. Shared plumbing so they don't each repeat it:
//  - ONE window.fetch wrapper that dispatches to small "hooks" (instead of one
//    wrapper per script, each parsing the URL and adding a promise hop to every
//    request Kick makes);
//  - the settings relayed by the isolated-world bridge (src/content/bridge.js),
//    with a wait-until-known helper and a change listener;
//  - a cheap "the URL path changed" callback for single-page navigation.
// Exposed as the single non-enumerable window.__kickTools.
(() => {
  if (window.__kickTools) return;

  const MSG_SOURCE = "kick-tools";
  const TAG = "[My'Kick]";

  // --- fetch hooks ----------------------------------------------------------
  //
  // A hook is { match(url, init) -> boolean, run(next, url, input, init) }.
  //  - match is synchronous and cheap; `url` is the parsed request URL (a URL
  //    object, resolved against location.href) or null when it can't be parsed.
  //    A throwing match counts as "no match".
  //  - run is async; next() calls the next inner hook, or the original fetch
  //    with the original `this` and arguments, and returns its promise.
  //    next(input, init) passes changed arguments on instead (inner hooks then
  //    get those as their input/init; `url` stays the parsed original).
  // Hooks nest in registration order: the first one registered is innermost,
  // the last one outermost (the same nesting separate wrappers gave when each
  // script wrapped whatever window.fetch was at its load time).

  const origFetch = window.fetch;
  const hooks = [];
  let installed = false;

  const requestUrl = (input) => {
    try {
      const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input?.url;
      return new URL(raw, location.href);
    } catch {
      return null;
    }
  };

  const install = () => {
    installed = true;
    window.fetch = function (input, init) {
      const url = requestUrl(input);
      let chain = null;
      for (const hook of hooks) {
        let hit = false;
        try {
          hit = !!hook.match(url, init);
        } catch {}
        if (hit) (chain ||= []).push(hook);
      }
      // Nothing to do for this request: hand back the original promise as is.
      if (!chain) return origFetch.apply(this, arguments);

      const self = this;
      // chain[0] is the innermost matching hook, the last one the outermost.
      const call = (i, args) =>
        i < 0
          ? origFetch.apply(self, args)
          : chain[i].run((...changed) => call(i - 1, changed.length ? changed : args), url, args[0], args[1]);
      return call(chain.length - 1, arguments);
    };
  };

  const fetchHook = (hook) => {
    if (typeof origFetch !== "function") return;
    hooks.push(hook);
    if (!installed) install();
  };

  // --- settings ---------------------------------------------------------------

  let settings = null;
  const waiters = new Set();
  const listeners = [];

  const settingsReady = (timeoutMs = 1000) =>
    settings
      ? Promise.resolve(settings)
      : new Promise((resolve) => {
          waiters.add(resolve);
          // Don't hold a request forever if the bridge never answers.
          setTimeout(() => {
            waiters.delete(resolve);
            resolve(settings || {});
          }, timeoutMs);
        });

  const onSettings = (fn) => {
    listeners.push(fn);
  };

  window.addEventListener("message", (e) => {
    const d = e.data;
    if (e.source !== window || !d || d.source !== MSG_SOURCE || d.dir !== "to-page" || d.type !== "settings") return;
    const prev = settings;
    settings = d.settings || {};
    for (const resolve of waiters) resolve(settings);
    waiters.clear();
    for (const fn of listeners) {
      try {
        fn(settings, prev);
      } catch (err) {
        console.warn(TAG, "settings listener failed", err);
      }
    }
  });

  // --- route changes ----------------------------------------------------------

  // Calls fn after location.pathname changed without a page load. Returns false
  // when the Navigation API is missing: the caller then has to fall back to
  // whatever it did before (usually: stay always on).
  const onRouteChange = (fn) => {
    if (!window.navigation || typeof window.navigation.addEventListener !== "function") return false;
    let last = location.pathname;
    const check = () => {
      if (location.pathname === last) return;
      last = location.pathname;
      try {
        fn();
      } catch (err) {
        console.warn(TAG, "route listener failed", err);
      }
    };
    window.navigation.addEventListener("currententrychange", check);
    window.addEventListener("popstate", check);
    return true;
  };

  Object.defineProperty(window, "__kickTools", {
    value: Object.freeze({
      fetchHook,
      // Bound, so it is safe to call as kt.origFetch(...) (a native fetch throws
      // "Illegal invocation" with any other object as `this`).
      origFetch: typeof origFetch === "function" ? origFetch.bind(window) : undefined,
      settings: () => settings,
      settingsReady,
      onSettings,
      onRouteChange,
    }),
    configurable: true,
    enumerable: false,
    writable: false,
  });
})();
