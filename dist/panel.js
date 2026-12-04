// src/panel/main.ts
function el(tag, className = "", text = "") {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}
async function render() {
  const root = document.getElementById("app");
  if (!root) return;
  let state;
  try {
    state = await orca.plugin.request("pg.state");
  } catch (error) {
    const code = error?.code;
    root.replaceChildren(el("p", "error", `Could not reach the plugin worker${typeof code === "string" ? ` (${code})` : ""}.`));
    return;
  }
  root.replaceChildren(
    el("h1", "", "PostgreSQL Studio"),
    el("p", "muted", "No connections yet. Connection manager arrives in M1."),
    el("footer", "muted small", `v${state.version} · ${state.connected} connected`)
  );
}
orca.plugin.on("pg.changed", () => void render());
void render();
