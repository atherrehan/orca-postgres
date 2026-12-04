// src/panel/dom.ts
function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  if (props.className) node.className = props.className;
  if (props.text !== void 0) node.textContent = props.text;
  for (const [name, value] of Object.entries(props.attrs ?? {})) node.setAttribute(name, value);
  for (const [name, handler] of Object.entries(props.on ?? {})) node.addEventListener(name, handler);
  for (const child of children) if (child) node.append(child);
  return node;
}
function button(text, onClick, className = "btn") {
  return el("button", { className, text, attrs: { type: "button" }, on: { click: () => onClick() } });
}
function field(label, control, hint) {
  const id = control.id || `f-${Math.random().toString(36).slice(2, 9)}`;
  control.id = id;
  return el("div", { className: "field" }, [
    el("label", { text: label, attrs: { for: id } }),
    control,
    hint ? el("p", { className: "hint", text: hint }) : null
  ]);
}
function input(type, value, attrs = {}) {
  const node = el("input", { className: "input", attrs: { type, spellcheck: "false", autocomplete: "off", ...attrs } });
  node.value = value;
  return node;
}
function select(options, value) {
  const node = el("select", { className: "input" });
  for (const option of options) {
    const item = el("option", { text: option.label, attrs: { value: option.value } });
    item.disabled = option.disabled === true;
    item.selected = option.value === value;
    node.append(item);
  }
  return node;
}
function checkbox(label, checked) {
  const box = el("input", { attrs: { type: "checkbox" } });
  box.checked = checked;
  return { row: el("label", { className: "check" }, [box, el("span", { text: label })]), box };
}

// src/shared/protocol.ts
var COLORS = ["none", "blue", "green", "orange", "red", "purple"];

// src/panel/format.ts
function target(p) {
  return `${p.user}@${p.host}:${p.port}/${p.database}`;
}
function describeTest(t) {
  const tls = t.tls ? `${t.tls.version}` : "no TLS";
  return `Connected as ${t.user} to ${t.database} · ${t.serverVersion} · ${tls} · ${t.ms} ms`;
}
function describeError(e) {
  const parts = [e.message];
  if (e.detail) parts.push(e.detail);
  if (e.sqlstate) parts.push(`(SQLSTATE ${e.sqlstate})`);
  return parts.join(" ");
}

// src/panel/views/form.ts
var TLS_OPTIONS = [
  { value: "verify-full", label: "Verify certificate and host name (recommended)" },
  { value: "verify-ca", label: "Verify certificate only" },
  { value: "disable", label: "Disable TLS (insecure)" }
];
function profileForm(existing, ctx, actions) {
  const entra = existing?.auth.kind === "entra" ? existing.auth : null;
  const name = input("text", existing?.name ?? "", { maxlength: "64", placeholder: "e.g. Local dev" });
  const host = input("text", existing?.host ?? "localhost", { maxlength: "253" });
  const port = input("number", String(existing?.port ?? 5432), { min: "1", max: "65535" });
  const database = input("text", existing?.database ?? "postgres", { maxlength: "63" });
  const user = input("text", existing?.user ?? "postgres", { maxlength: "128" });
  const userHint = el("p", { className: "hint" });
  const authKind = select(
    [
      { value: "password", label: "User name and password" },
      { value: "entra", label: "Microsoft Entra ID" }
    ],
    existing?.auth.kind ?? "password"
  );
  const password = input("password", "", { maxlength: "1024", placeholder: existing?.hasPassword ? "●●●●●●●● (saved)" : "" });
  const remember = checkbox("Remember in the OS keyring", ctx.keyringOk && (existing?.auth.kind === "password" ? existing.auth.remember : true));
  remember.box.disabled = !ctx.keyringOk;
  let forget = false;
  const forgetButton = existing?.hasPassword ? button("Forget saved password", () => {
    forget = true;
    password.placeholder = "";
    forgetButton?.remove();
  }, "btn link") : null;
  const passwordSection = el("div", { className: "group" }, [
    field("Password", password, ctx.keyringOk ? void 0 : "No OS keyring is available, so the password is asked for each time."),
    remember.row,
    forgetButton
  ]);
  const source = select(
    [
      { value: "azure-cli", label: "Azure CLI (uses your `az login`)" },
      { value: "browser", label: "Browser sign-in with Microsoft (MFA)" }
    ],
    entra?.source ?? "azure-cli"
  );
  const scope = select(
    [
      { value: "azure-flexible", label: "Azure Database for PostgreSQL" },
      { value: "cosmos", label: "Azure Cosmos DB for PostgreSQL" },
      { value: "custom", label: "Custom scope" }
    ],
    entra?.scope ?? "azure-flexible"
  );
  const customScope = input("text", entra?.customScope ?? "", { maxlength: "256", placeholder: "https://…/.default" });
  const customRow = field("Custom scope", customScope, "An https scope ending in /.default.");
  const browserNote = el("p", { className: "hint warn" });
  const entraSection = el("div", { className: "group" }, [field("Token from", source), browserNote, field("Service", scope), customRow]);
  const tlsMode = select(TLS_OPTIONS, existing?.tls.mode ?? "verify-full");
  const tlsWarning = el("p", { className: "warn small" });
  const caPem = el("textarea", { className: "input mono", attrs: { rows: "4", spellcheck: "false", placeholder: "-----BEGIN CERTIFICATE-----" } });
  caPem.value = existing?.tls.caPem ?? "";
  const readOnly = checkbox("Read-only (the server refuses writes)", existing?.readOnly ?? false);
  const production = checkbox("Production (confirm dangerous statements)", existing?.production ?? false);
  const color = select(COLORS.map((c) => ({ value: c, label: c === "none" ? "No colour" : c[0].toUpperCase() + c.slice(1) })), existing?.color ?? "none");
  const message = el("p", { className: "form-message", attrs: { role: "status" } });
  const sync = () => {
    const isEntra = authKind.value === "entra";
    passwordSection.hidden = isEntra;
    entraSection.hidden = !isEntra;
    customRow.hidden = scope.value !== "custom";
    userHint.textContent = isEntra ? "Your Entra sign-in name (e.g. name@company.com), or the Entra group name the server knows." : "";
    browserNote.textContent = isEntra && source.value === "browser" && !ctx.browserConfigured ? "Browser sign-in needs your Entra app (client) ID in PostgreSQL Studio settings first." : "";
    if (isEntra && tlsMode.value === "disable") tlsMode.value = "verify-full";
    tlsWarning.textContent = tlsMode.value === "disable" ? "Without TLS, your password and data travel in plain text. Only use this for a local server." : tlsMode.value === "verify-ca" ? "The certificate is checked, but not that it belongs to this host name." : "";
  };
  for (const control of [authKind, source, scope, tlsMode]) control.addEventListener("change", sync);
  sync();
  const authConfig = () => {
    if (authKind.value !== "entra") return { kind: "password", remember: remember.box.checked };
    const a = { kind: "entra", source: source.value, scope: scope.value };
    if (a.scope === "custom") a.customScope = customScope.value.trim();
    return a;
  };
  const draft = () => {
    const d = {
      name: name.value,
      host: host.value,
      port: Number(port.value),
      database: database.value,
      user: user.value,
      auth: authConfig(),
      tls: caPem.value.trim() ? { mode: tlsMode.value, caPem: caPem.value } : { mode: tlsMode.value },
      readOnly: readOnly.box.checked,
      production: production.box.checked,
      color: color.value
    };
    if (existing) d.id = existing.id;
    return d;
  };
  const show2 = (kind, text) => {
    message.className = `form-message ${kind}`;
    message.textContent = text;
  };
  const showError = (error) => show2("error", describeError(error));
  const busy = (on) => {
    for (const b of [saveButton, testButton]) b.disabled = on;
  };
  const testButton = button("Test connection", () => {
    busy(true);
    show2("muted", authKind.value === "entra" ? "Getting a Microsoft token and connecting…" : "Connecting…");
    const typed = authKind.value === "password" ? password.value || void 0 : void 0;
    void actions.test(draft(), typed).then((result) => {
      busy(false);
      if (result.ok) show2("ok", `✓ ${describeTest(result.data)}`);
      else if (result.error.code === "signin_required") show2("error", "Save first, then use “Sign in with Microsoft” on the connection.");
      else showError(result.error);
    });
  });
  const saveButton = button("Save", () => {
    busy(true);
    const typed = password.value;
    password.value = "";
    const pw = authKind.value === "entra" ? null : forget ? null : typed !== "" ? typed : void 0;
    void actions.save(draft(), pw).then((result) => {
      busy(false);
      if (result.ok) actions.done();
      else showError(result.error);
    });
  }, "btn primary");
  return el("section", { className: "form" }, [
    el("h2", { text: existing ? `Edit ${existing.name}` : "New connection" }),
    field("Name", name),
    field("Host", host, "Host name or IP address only."),
    el("div", { className: "row2" }, [field("Port", port), field("Database", database)]),
    field("User", user),
    userHint,
    field("Authentication", authKind),
    passwordSection,
    entraSection,
    field("TLS", tlsMode),
    tlsWarning,
    el("details", {}, [el("summary", { text: "Custom CA certificate (optional)" }), caPem]),
    readOnly.row,
    production.row,
    field("Colour", color),
    el("div", { className: "actions" }, [testButton, saveButton, button("Cancel", () => actions.done())]),
    message
  ]);
}

// src/panel/views/list.ts
function badge(text, kind = "") {
  return el("span", { className: `badge ${kind}`, text });
}
function authBadge(profile) {
  if (profile.auth.kind === "password") return badge(profile.hasPassword ? "Password saved" : "Asks for password");
  return badge(profile.auth.source === "azure-cli" ? "Entra ID · Azure CLI" : "Entra ID · Browser", "accent");
}
var signInListeners = /* @__PURE__ */ new Map();
function card(profile, actions) {
  const status = el("p", { className: "form-message", attrs: { role: "status" } });
  const ask = input("password", "", { placeholder: "Password for this test", maxlength: "1024" });
  const askRow = el("div", { className: "ask" }, [ask]);
  askRow.hidden = true;
  const signInRow = el("div", { className: "actions" });
  signInRow.hidden = true;
  const say = (kind, text) => {
    status.className = `form-message ${kind}`;
    status.textContent = text;
  };
  const runTest = () => {
    const typed = ask.value || void 0;
    ask.value = "";
    say("muted", profile.auth.kind === "entra" ? "Getting a Microsoft token and connecting…" : "Connecting…");
    void actions.test(profile.id, typed).then((result) => {
      if (result.ok) {
        askRow.hidden = true;
        signInRow.hidden = true;
        say("ok", `✓ ${describeTest(result.data)}`);
        return;
      }
      say("error", describeError(result.error));
      if (result.error.code === "password_required" || result.error.code === "auth_failed" && profile.auth.kind === "password") {
        askRow.hidden = false;
        ask.focus();
      }
      if (result.error.code === "signin_required") offerSignIn();
    });
  };
  const offerSignIn = () => {
    signInRow.hidden = false;
    signInRow.replaceChildren(
      button("Sign in with Microsoft", () => {
        say("muted", "Preparing Microsoft sign-in…");
        void actions.signIn(profile.id).then((result) => {
          if (!result.ok) {
            say("error", describeError(result.error));
            return;
          }
          const url = result.data.url;
          signInRow.replaceChildren(
            button("Open Microsoft sign-in page", () => {
              void actions.openExternal(url).then((opened) => {
                say("muted", opened ? "Finish signing in in your browser, then come back here." : "The sign-in page was not opened.");
              });
            }, "btn small primary")
          );
          say("muted", "Click to open the Microsoft sign-in page in your browser.");
        });
      }, "btn small primary")
    );
  };
  signInListeners.set(profile.id, (ok, message) => {
    if (ok) {
      signInRow.hidden = true;
      say("ok", "✓ Signed in with Microsoft. Testing the connection…");
      runTest();
    } else say("error", message ?? "Sign-in failed.");
  });
  ask.addEventListener("keydown", (event) => {
    if (event.key === "Enter") runTest();
  });
  let armed;
  const del = button("Delete", () => {
    if (armed === void 0) {
      del.textContent = "Click again to delete";
      del.classList.add("danger");
      armed = setTimeout(() => {
        armed = void 0;
        del.textContent = "Delete";
        del.classList.remove("danger");
      }, 4e3);
      return;
    }
    clearTimeout(armed);
    void actions.remove(profile.id).then((result) => {
      if (!result.ok) say("error", describeError(result.error));
    });
  }, "btn small");
  const badges = [
    profile.production ? badge("Production", "danger") : null,
    profile.readOnly ? badge("Read-only") : null,
    profile.tls.mode === "disable" ? badge("No TLS", "danger") : profile.tls.mode === "verify-ca" ? badge("TLS: CA only", "warn") : null,
    authBadge(profile)
  ];
  return el("li", { className: `card color-${profile.color}` }, [
    el("div", { className: "card-head" }, [el("strong", { text: profile.name })]),
    el("p", { className: "muted small mono", text: target(profile) }),
    el("div", { className: "badges" }, badges),
    el("div", { className: "actions" }, [
      button("Test", runTest, "btn small"),
      button("Edit", () => actions.edit(profile), "btn small"),
      del
    ]),
    askRow,
    signInRow,
    status
  ]);
}
function connectionList(profiles, actions) {
  signInListeners.clear();
  const usesBrowser = profiles.some((p) => p.auth.kind === "entra" && p.auth.source === "browser");
  const signOutNote = el("span", { className: "muted small" });
  return el("section", { className: "list" }, [
    el("div", { className: "list-head" }, [
      el("h2", { text: "Connections" }),
      button("+ Add", () => actions.add(), "btn small primary")
    ]),
    profiles.length ? el("ul", { className: "cards" }, profiles.map((p) => card(p, actions))) : el("p", { className: "muted", text: "No connections yet. Add one to get started." }),
    usesBrowser ? el("div", { className: "actions" }, [
      button("Sign out of Microsoft", () => {
        void actions.signOut().then((r) => {
          signOutNote.textContent = r.ok ? "Signed out. Microsoft tokens removed." : describeError(r.error);
        });
      }, "btn link"),
      signOutNote
    ]) : null
  ]);
}

// src/panel/main.ts
var root = document.getElementById("app");
var REQUEST_TIMEOUT = 6e4;
async function safely(request) {
  try {
    return await request;
  } catch (error) {
    const code = error?.code;
    const failure = {
      code: "internal",
      message: `The plugin worker did not answer${typeof code === "string" ? ` (${code})` : ""}. Try again.`
    };
    return { ok: false, error: failure };
  }
}
async function openExternal(url) {
  if (!orca.shell) return false;
  const result = await orca.shell.openExternal(url);
  return result.opened;
}
function show(...nodes) {
  root?.replaceChildren(el("h1", { text: "PostgreSQL Studio" }), ...nodes);
}
async function renderList() {
  let state;
  let profiles;
  let ctx;
  try {
    const [s, p, auth] = await Promise.all([
      orca.plugin.request("pg.state"),
      orca.plugin.request("pg.profiles.list"),
      orca.plugin.request("pg.auth.info")
    ]);
    state = s;
    profiles = p;
    ctx = { keyringOk: s.keyring === "os-keyring", browserConfigured: auth.browserConfigured };
  } catch {
    show(el("p", { className: "error", text: "Could not reach the plugin worker." }));
    return;
  }
  show(
    connectionList(profiles, {
      add: () => renderForm(null, ctx),
      edit: (profile) => renderForm(profile, ctx),
      remove: (id) => safely(orca.plugin.request("pg.profiles.delete", { id })),
      test: (id, password) => safely(orca.plugin.request("pg.profiles.test", password ? { id, password } : { id }, { timeoutMs: REQUEST_TIMEOUT })),
      signIn: (id) => safely(orca.plugin.request("pg.auth.signIn", { id }, { timeoutMs: REQUEST_TIMEOUT })),
      openExternal,
      signOut: () => safely(orca.plugin.request("pg.auth.signOut"))
    }),
    el("footer", { className: "muted small", text: `v${state.version} · ${state.connected} connected` })
  );
}
function renderForm(existing, ctx) {
  show(
    profileForm(existing, ctx, {
      save: (profile, password) => safely(orca.plugin.request("pg.profiles.save", password === void 0 ? { profile } : { profile, password })),
      test: (draft, password) => safely(orca.plugin.request("pg.profiles.test", password ? { draft, password } : { draft }, { timeoutMs: REQUEST_TIMEOUT })),
      done: () => void renderList()
    })
  );
}
orca.plugin.on("pg.changed", () => {
  if (!root?.querySelector(".form")) void renderList();
});
orca.plugin.on("pg.signin", (event) => signInListeners.get(event.profileId)?.(event.ok, event.message));
void renderList();
