(function installGroupSignalBrowserCompat() {
  const chromeApi = globalThis.chrome;
  const browserApi = globalThis.browser;
  if (!chromeApi || !browserApi || chromeApi.__groupSignalCompatInstalled) return;

  function child(root, path) {
    return path.reduce((value, key) => value?.[key], root);
  }

  function patch(path) {
    const methodName = path[path.length - 1];
    const parentPath = path.slice(0, -1);
    const chromeParent = child(chromeApi, parentPath);
    const browserParent = child(browserApi, parentPath);
    const original = chromeParent?.[methodName];
    const browserMethod = browserParent?.[methodName];
    if (typeof original !== "function" || original.__groupSignalCompatWrapped) return;
    const promiseMethod =
      typeof browserMethod === "function" && browserMethod !== original && browserParent !== chromeParent
        ? browserMethod
        : null;

    const wrapped = function groupSignalCompatMethod(...args) {
      if (typeof args[args.length - 1] === "function") {
        return original.apply(chromeParent, args);
      }
      if (promiseMethod) {
        return promiseMethod.apply(browserParent, args);
      }
      return new Promise((resolve, reject) => {
        let settled = false;
        const finish = (value) => {
          if (settled) return;
          settled = true;
          resolve(value);
        };
        const fail = (error) => {
          if (settled) return;
          settled = true;
          reject(error);
        };
        try {
          const returned = original.call(chromeParent, ...args, (value) => {
            const error = chromeApi.runtime?.lastError;
            if (error) {
              fail(new Error(error.message || String(error)));
              return;
            }
            finish(value);
          });
          if (returned && typeof returned.then === "function") {
            returned.then(finish, fail);
          }
        } catch (error) {
          fail(error);
        }
      });
    };
    wrapped.__groupSignalCompatWrapped = true;
    chromeParent[methodName] = wrapped;
  }

  [
    ["storage", "local", "get"],
    ["storage", "local", "set"],
    ["tabs", "create"],
    ["tabs", "get"],
    ["tabs", "query"],
    ["tabs", "sendMessage"],
    ["tabs", "update"],
    ["windows", "update"],
    ["scripting", "executeScript"],
    ["notifications", "create"],
    ["notifications", "clear"],
    ["alarms", "create"],
    ["alarms", "clear"],
  ].forEach(patch);

  try {
    chromeApi.__groupSignalCompatInstalled = true;
  } catch { }
})();
