import { createRequire as __pgsCreateRequire } from 'node:module'; const require = __pgsCreateRequire(import.meta.url);

// src/shared/protocol.ts
var VERSION = "0.1.0";

// src/worker/main.ts
function statusText(connected) {
  return `PG: ${connected} connected`;
}
function activate(orca) {
  const state = { version: VERSION, connected: 0 };
  const refreshStatusBar = async () => {
    try {
      await orca.host.call("statusBar.update", {
        id: "connections",
        text: statusText(state.connected),
        tone: state.connected > 0 ? "success" : "neutral",
        tooltip: `PostgreSQL Studio ${VERSION}`
      });
    } catch {
    }
  };
  orca.panels.handle("pg.state", () => ({ ...state }));
  void refreshStatusBar();
  orca.log(`PostgreSQL Studio worker ${VERSION} started`);
}
export {
  activate as default,
  statusText
};
