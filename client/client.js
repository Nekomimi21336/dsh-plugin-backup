/**
 * dsh-advanced-module-backup — client half: the "バックアップ" panel in the plugin's settings.
 * Export asks the host route for a self-extracting file and downloads it; import reads a file, shows what would
 * change, and only writes after you confirm. Browser-side settings (localStorage) travel with the file.
 * Wire format: window.__ModuleLoader__.load({ id, factory(require) }).
 */
window.__ModuleLoader__.load({ id: "dsh-advanced-module-backup", factory: (require) => {
var module = { exports: {} }; var exports = module.exports;

const React = require("react");
const h = React.createElement;
const NAME = "dsh-advanced-module-backup";
const ROUTE = "/dsh-backup";
const LS_RE = /^dsh-advanced-module-[\w.-]+$/;

const T = {
  ja: {
    title: "バックアップと復元", note: "設定・プラグイン本体・プラグインのデータを1つのファイルにまとめます。APIキーなどの認証情報（.credentials.yaml）は入りません。",
    exp: "バックアップを作る", incl: "含めるもの", plugins: "プラグイン本体と設定（必須）", data: "プラグインのデータ（コスト履歴など）", sessions: "会話履歴（大きくなります。別端末ではワークスペースのパスが合いません）", browser: "この画面の設定（表示・ON/OFFなど）",
    redact: "APIキーらしき値は伏せる", make: "ファイルを作って保存", making: "作成中…", done: "保存しました", files: "ファイル", warn: "注意",
    imp: "バックアップから復元する", pick: "ファイルを選ぶ（.mjs / .json）", analyzing: "確認中…", plan: "復元の内容", made: "作成", plug: "プラグイン", newc: "新規", chg: "変更", sam: "同じ", skp: "スキップ",
    install: "復元後に pnpm install を実行する（数分かかります）", go: "この内容で復元する", cancel: "やめる", running: "復元中…（pnpm install が走ると数分かかります）",
    ok: "復元しました。DSH を再起動すると反映されます。", written: "書き込み", backups: "退避 (.bak-日時)", ls: "この画面の設定も読み込む", failed: "失敗しました", where: "復元先",
    changedList: "上書きされるファイル（元のファイルは .bak-日時 として残ります）", install_ng: "pnpm install に失敗した場所があります",
    prof: "プロファイルの復元先", pNone: "復元しない", pNew: "新規に作る（同名）", cli: "別端末では、作ったファイルを置いて node ファイル名 restore を実行するだけでも復元できます。",
  },
  en: {
    title: "Backup & restore", note: "Bundles settings, plugin sources and plugin data into one file. Credentials (.credentials.yaml) are never included.",
    exp: "Create a backup", incl: "Include", plugins: "Plugin sources and settings (always)", data: "Plugin data (cost history, …)", sessions: "Conversation history (large; workspace paths won't match on another machine)", browser: "This UI's settings (toggles, layout…)",
    redact: "Mask values that look like API keys", make: "Create and save file", making: "Creating…", done: "Saved", files: "files", warn: "Notes",
    imp: "Restore from a backup", pick: "Choose a file (.mjs / .json)", analyzing: "Checking…", plan: "What a restore does", made: "Created", plug: "Plugins", newc: "new", chg: "changed", sam: "same", skp: "skipped",
    install: "Run pnpm install afterwards (takes minutes)", go: "Restore this", cancel: "Cancel", running: "Restoring… (pnpm install can take minutes)",
    ok: "Restored. Restart DSH to apply.", written: "written", backups: "kept as .bak-time", ls: "Also load this UI's settings", failed: "Failed", where: "Target",
    changedList: "Files that will be overwritten (the old copy stays as .bak-time)", install_ng: "pnpm install failed in some places",
    prof: "Restore each profile into", pNone: "Do not restore", pNew: "Create new (same name)", cli: "On another machine you can also place the file and run: node <file> restore",
  },
};
const lang = () => ((document.documentElement.lang || navigator.language || "ja").toLowerCase().startsWith("ja") ? "ja" : "en");

async function call(body) {
  const r = await fetch(ROUTE, { method: "POST", headers: { "content-type": "application/json", "x-dsh-backup": "1" }, body: JSON.stringify(body) });
  let j = null; try { j = await r.json(); } catch (e) { /* not json */ }
  if (!r.ok) throw new Error((j && j.error) || ("HTTP " + r.status));
  return j;
}
function save(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/javascript" }));
  const a = document.createElement("a"); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
function ownStorage() {
  const out = {};
  try { for (let i = 0; i < window.localStorage.length; i++) { const k = window.localStorage.key(i); if (LS_RE.test(k)) out[k] = window.localStorage.getItem(k); } } catch (e) { /* blocked */ }
  return out;
}

const box = { border: "1px solid rgba(127,127,127,.35)", borderRadius: 8, padding: "10px 12px", margin: "10px 0" };
const btn = (primary) => ({ cursor: "pointer", padding: "6px 14px", borderRadius: 6, border: "1px solid " + (primary ? "rgba(90,140,255,.7)" : "rgba(127,127,127,.5)"), background: primary ? "rgba(90,140,255,.22)" : "transparent", color: "inherit", font: "inherit", marginRight: 8 });
const row = (label, checked, onChange, disabled) => h("label", { style: { display: "flex", gap: 6, alignItems: "flex-start", margin: "4px 0", opacity: disabled ? 0.6 : 1 } }, h("input", { type: "checkbox", checked, disabled, onChange: (e) => onChange(e.target.checked), style: { marginTop: 3 } }), h("span", null, label));

function Panel() {
  const t = T[lang()];
  const [opt, setOpt] = React.useState({ data: true, sessions: false, browser: true, redact: true });
  const [exp, setExp] = React.useState({ state: "idle" });
  const [imp, setImp] = React.useState({ state: "idle" });
  const [install, setInstall] = React.useState(true);
  const [withLs, setWithLs] = React.useState(true);
  const fileRef = React.useRef(null);

  async function doExport() {
    setExp({ state: "busy" });
    try {
      const r = await call({ action: "export", include: { data: opt.data, sessions: opt.sessions }, redact: opt.redact, localStorage: opt.browser ? ownStorage() : {} });
      save(r.filename, r.text);
      setExp({ state: "done", r });
    } catch (e) { setExp({ state: "error", msg: String(e.message || e) }); }
  }
  async function onFile(e) {
    const f = e.target.files && e.target.files[0]; e.target.value = "";
    if (!f) return;
    setImp({ state: "busy", msg: t.analyzing });
    try {
      const text = await f.text();
      const p = await call({ action: "plan", text });
      setImp({ state: "plan", text, p, name: f.name });
    } catch (err) { setImp({ state: "error", msg: String(err.message || err) }); }
  }
  async function replan(map) {
    const { text } = imp;
    try { const p = await call({ action: "plan", text, profileMap: map }); setImp({ ...imp, p }); } catch (err) { setImp({ state: "error", msg: String(err.message || err) }); }
  }
  async function doRestore() {
    const { text, p } = imp;
    setImp({ state: "busy", msg: t.running });
    try {
      const r = await call({ action: "restore", text, install, profileMap: p.profileMap });
      let ls = 0;
      if (withLs) for (const [k, v] of Object.entries(p.localStorage || {})) if (LS_RE.test(k)) { try { window.localStorage.setItem(k, v); ls++; } catch (e) { /* blocked */ } }
      setImp({ state: "done", r, ls });
    } catch (err) { setImp({ state: "error", msg: String(err.message || err) }); }
  }

  const warnList = (arr) => arr && arr.length ? h("div", { style: { marginTop: 8, fontSize: 12, opacity: 0.85 } }, h("b", null, t.warn), arr.map((w, i) => h("div", { key: i }, "· " + w))) : null;
  const err = (s) => s.state === "error" ? h("div", { style: { color: "#e5484d", marginTop: 8 } }, t.failed + ": " + s.msg) : null;

  const exportBox = h("div", { style: box },
    h("div", { style: { fontWeight: 600, marginBottom: 6 } }, t.exp),
    h("div", { style: { opacity: 0.7, fontSize: 12 } }, t.incl),
    row(t.plugins, true, () => {}, true),
    row(t.data, opt.data, (v) => setOpt({ ...opt, data: v })),
    row(t.browser, opt.browser, (v) => setOpt({ ...opt, browser: v })),
    row(t.sessions, opt.sessions, (v) => setOpt({ ...opt, sessions: v })),
    row(t.redact, opt.redact, (v) => setOpt({ ...opt, redact: v })),
    h("div", { style: { marginTop: 8 } }, h("button", { type: "button", style: btn(true), disabled: exp.state === "busy", onClick: doExport }, exp.state === "busy" ? t.making : t.make)),
    exp.state === "done" ? h("div", { style: { marginTop: 8, fontSize: 12 } }, "✓ " + t.done + ": " + exp.r.filename + "（" + t.plug + " " + exp.r.plugins.length + " / " + exp.r.files + " " + t.files + "）", warnList(exp.r.warnings)) : null,
    err(exp));

  let importBody;
  if (imp.state === "plan") {
    const p = imp.p, s = p.summary || {};
    const tot = Object.values(s).reduce((a, c) => ({ new: a.new + c.new, changed: a.changed + c.changed, same: a.same + c.same, skip: a.skip + c.skip }), { new: 0, changed: 0, same: 0, skip: 0 });
    importBody = h("div", null,
      h("div", { style: { fontSize: 12, margin: "4px 0" } }, imp.name + " — " + t.made + " " + new Date(p.createdAt).toLocaleString() + " (" + p.platform + ")"),
      h("div", { style: { fontSize: 12 } }, t.plug + ": " + (p.plugins.join(", ") || "-")),
      h("div", { style: { margin: "6px 0" } }, t.newc + " " + tot.new + " / " + t.chg + " " + tot.changed + " / " + t.sam + " " + tot.same + " / " + t.skp + " " + tot.skip),
      p.changed.length ? h("details", { style: { fontSize: 12, margin: "4px 0" } }, h("summary", null, t.changedList + " (" + p.changed.length + ")"), p.changed.map((c) => h("div", { key: c, style: { fontFamily: "ui-monospace,Consolas,monospace" } }, c))) : null,
      (p.profiles || []).length ? h("div", { style: { margin: "6px 0", fontSize: 12 } }, h("div", { style: { opacity: 0.7 } }, t.prof),
        p.profiles.map((n) => h("div", { key: n, style: { display: "flex", gap: 8, alignItems: "center", margin: "3px 0" } },
          h("span", { style: { minWidth: 90, fontFamily: "ui-monospace,Consolas,monospace" } }, n + " →"),
          h("select", { value: p.profileMap[n] || "", style: { font: "inherit", padding: "3px 6px" }, onChange: (e) => replan({ ...p.profileMap, [n]: e.target.value || null }) },
            h("option", { value: "" }, t.pNone),
            p.localProfiles.map((l) => h("option", { key: l, value: l }, l)),
            p.localProfiles.includes(n) ? null : h("option", { value: n }, t.pNew + ": " + n))))) : null,
      row(t.install, install, setInstall),
      Object.keys(p.localStorage || {}).length ? row(t.ls + " (" + Object.keys(p.localStorage).length + ")", withLs, setWithLs) : null,
      warnList(p.warnings),
      h("div", { style: { marginTop: 10 } }, h("button", { type: "button", style: btn(true), onClick: doRestore }, t.go), h("button", { type: "button", style: btn(false), onClick: () => setImp({ state: "idle" }) }, t.cancel)));
  } else if (imp.state === "busy") importBody = h("div", null, imp.msg);
  else if (imp.state === "done") {
    const bad = imp.r.installs.filter((i) => !i.ok);
    importBody = h("div", null,
      h("div", { style: { color: "#30a46c" } }, "✓ " + t.ok),
      h("div", { style: { fontSize: 12, margin: "4px 0" } }, t.written + " " + imp.r.summary.written + " / " + t.backups + " " + imp.r.summary.backups + (imp.ls ? " / UI " + imp.ls : "")),
      bad.length ? h("div", { style: { color: "#e5484d", fontSize: 12 } }, t.install_ng, bad.map((i) => h("pre", { key: i.dir, style: { whiteSpace: "pre-wrap" } }, i.dir + "\n" + i.tail))) : null,
      warnList(imp.r.warnings),
      h("div", { style: { marginTop: 8 } }, h("button", { type: "button", style: btn(false), onClick: () => setImp({ state: "idle" }) }, "OK")));
  } else importBody = h("div", null,
    h("input", { ref: fileRef, type: "file", accept: ".mjs,.json,.js", style: { display: "none" }, onChange: onFile }),
    h("button", { type: "button", style: btn(false), onClick: () => fileRef.current && fileRef.current.click() }, t.pick),
    err(imp));

  const importBox = h("div", { style: box }, h("div", { style: { fontWeight: 600, marginBottom: 6 } }, t.imp), importBody);

  return h("div", { style: { font: "13px/1.6 system-ui, sans-serif", margin: "12px 0", maxWidth: 680 } },
    h("div", { style: { opacity: 0.75, fontSize: 12 } }, t.note), exportBox, importBox,
    h("div", { style: { opacity: 0.6, fontSize: 11 } }, t.cli));
}

const inject = ["slots"];
function apply(ctx) {
  ctx.slots.inject("plugins.bundle.config", () => ctx.slots.register({ name: "plugins.bundle.config", key: NAME }, Panel));
}

exports.name = NAME;
exports.inject = inject;
exports.apply = apply;
return module.exports;
} });
