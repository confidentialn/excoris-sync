/* Excoris Sync: keeps an Obsidian vault and an Exodus Vault (https://excor.is) in step.
 * Everything is encrypted here with your vault key before it leaves Obsidian (note titles and text, file names and
 * contents); Excoris only stores ciphertext. It never silently overwrites: if something changed in both places since
 * the last sync, both versions are kept.
 *
 * 1.2.0: attachments sync (images, PDFs, audio, any file, up to 25 MB each); optional sync of settings, themes,
 * CSS snippets and community plugins; version history for every note (a year) with restore; recover deleted notes.
 * Safety: a note this device can't decrypt is never treated as deleted, and a sync that would delete many local
 * files at once stops and asks first. */
const { Plugin, PluginSettingTab, Setting, Notice, Modal, TFile, normalizePath, requestUrl } = require("obsidian");
const nacl = naclModule.exports;

const DEFAULTS = { link: "", base: "https://excor.is", token: "", room: 0, key: "", everyMinutes: 5, lastSync: 0, lastFull: 0,
  remoteTs: 0, known: {}, knownFiles: {}, renames: [], excluded: [], version: 2, syncFiles: true, syncConfig: false };
const FULL_EVERY = 30 * 60 * 1000;            // a full sync (which also spots deletions on excor.is) at least every 30 min
const CONFLICT = / \(from Excoris \d{4}-\d{2}-\d{2}\)(\.[^.]+)?$/;   // conflict copies stay local
const MAX_FILE = 25 * 1024 * 1024;
const CONFIG_FILES = ["app.json", "appearance.json", "hotkeys.json", "core-plugins.json", "community-plugins.json"];
const PLUGIN_FILES = ["main.js", "manifest.json", "styles.css", "data.json"];
const OWN_ID = "excoris-sync";
const SETUP_URL = "https://excor.is/for/obsidian?from=plugin";
const CONNECT_URL = "https://excor.is/connect.html?from=obsidian";   // connector address + steps; no key in it

const b64 = (u8) => { let s = ""; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
const unb64 = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));
const hex = (u8) => [...u8].map((b) => b.toString(16).padStart(2, "0")).join("");
async function sha(text) { return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))).slice(0, 16); }
const titleOf = (path) => path.replace(/\.md$/i, "");                          // "Folder/Note.md" -> "Folder/Note"
const keyOf = (title) => title.trim().toLowerCase();
const safePath = (title) => title.split("/").map((p) => p.replace(/[\\:*?"<>|#^[\]]/g, " ").trim() || "untitled").join("/");
const when = (ts) => new Date(ts * 1000).toLocaleString();

module.exports = class ExcorisSync extends Plugin {
  async onload() {
    const saved = await this.loadData();
    this.settings = Object.assign(JSON.parse(JSON.stringify(DEFAULTS)), saved);   // fresh objects, never shared
    if (saved && saved.version !== 2) {          // 1.0 keyed notes by name only: move folder notes to full paths on next sync
      this.settings.known = {}; this.settings.version = 2; this.settings.migrate = !!this.settings.token; this.settings.remoteTs = 0;
    }
    this.addSettingTab(new SyncTab(this.app, this));
    this.addRibbonIcon("refresh-cw", "Sync with Excoris", () => this.sync(true));
    this.addCommand({ id: "sync-now", name: "Sync now", callback: () => this.sync(true) });
    this.addCommand({ id: "version-history", name: "Show version history of this note", checkCallback: (checking) => {
      const f = this.app.workspace.getActiveFile();
      if (!f || f.extension !== "md" || !this.ready()) return false;
      if (!checking) new HistoryModal(this.app, this, f).open();
      return true;
    } });
    this.addCommand({ id: "recover-deleted", name: "Recover deleted notes", callback: () => {
      if (this.ready()) new DeletedModal(this.app, this).open();
    } });
    this.addCommand({ id: "set-up", name: "Set up: get a free Exodus Vault on excor.is", callback: () => window.open(SETUP_URL) });
    this.addCommand({ id: "connect-ai", name: "Connect your AI (Claude, ChatGPT…) to this vault", callback: () => window.open(CONNECT_URL) });
    this.schedule();
    this.app.workspace.onLayoutReady(() => {          // after startup, so indexing existing files doesn't fire events
      if (!this.ready()) this.welcome();
      this.registerEvent(this.app.vault.on("modify", (f) => this.soon(f)));
      this.registerEvent(this.app.vault.on("create", (f) => this.soon(f)));
      this.registerEvent(this.app.vault.on("delete", (f) => this.soon(f)));
      this.registerEvent(this.app.vault.on("rename", (f, oldPath) => this.renamed(f, oldPath)));
    });
  }

  onunload() { window.clearTimeout(this._t); }

  welcome() {   // first run: point people at the site to make a vault and copy its link
    const frag = document.createDocumentFragment();
    frag.append("Excoris Sync isn't set up yet. Make a free Exodus Vault on ");
    const a = document.createElement("a"); a.href = SETUP_URL; a.textContent = "excor.is"; a.target = "_blank";
    frag.append(a, ", copy its connector link, then paste it in Settings → Excoris Sync.");
    new Notice(frag, 15000);
  }

  schedule() {
    if (this._iv) window.clearInterval(this._iv);
    this._iv = window.setInterval(() => this.sync(false), Math.max(1, this.settings.everyMinutes) * 60000);
    this.registerInterval(this._iv);
  }

  soon(f) {
    if (!(f instanceof TFile) || !this.ready()) return;
    if (f.extension !== "md" && !this.settings.syncFiles) return;
    window.clearTimeout(this._t); this._t = window.setTimeout(() => this.sync(false), 4000);  // batch quick edits
  }

  renamed(f, oldPath) {
    if (!(f instanceof TFile)) return;
    if (f.extension === "md" && /\.md$/i.test(oldPath)) {
      const from = keyOf(titleOf(oldPath));
      if (this.settings.known[from]) this.settings.renames.push({ from, to: keyOf(titleOf(f.path)) });
    }
    this.soon(f);   // other files: the old path is seen as deleted and the new one as new
  }

  ready() { return this.settings.token && this.settings.room && this.settings.key; }

  box() { return unb64(this.settings.key); }

  encBytes(u8) {
    const n = nacl.randomBytes(24), ct = nacl.secretbox(u8, n, this.box());
    const all = new Uint8Array(24 + ct.length); all.set(n); all.set(ct, 24); return b64(all);
  }

  decBytes(b) {
    const raw = unb64(b), out = nacl.secretbox.open(raw.slice(24), raw.slice(0, 24), this.box());
    if (!out) throw new Error("wrong key"); return out;
  }

  enc(text) { return this.encBytes(new TextEncoder().encode(text)); }

  dec(b) { return new TextDecoder().decode(this.decBytes(b)); }

  async hmac(text) {
    this._hk = this._hk || await crypto.subtle.importKey("raw", this.box(), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    return hex(new Uint8Array(await crypto.subtle.sign("HMAC", this._hk, new TextEncoder().encode(text)))).slice(0, 24);
  }

  noteId(title) { return this.hmac(keyOf(title)); }   // same id the website and AIs use

  fileId(path) { return this.hmac("file:" + path.toLowerCase()); }

  async api(method, path, body) {
    const r = await requestUrl({ url: this.settings.base.replace(/\/$/, "") + path, method, throw: false,
      headers: { Authorization: "Bearer " + this.settings.token, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body) });
    if (r.status >= 400) throw new Error(`Excoris ${r.status}: ${(r.json && r.json.detail) || r.text}`.slice(0, 200));
    return r.json;
  }

  excluded(path) {
    return this.settings.excluded.some((d) => d && (path === d || path.startsWith(d.replace(/\/$/, "") + "/")));
  }

  async ensureFolder(path) {
    const dir = path.split("/").slice(0, -1);
    for (let i = 1; i <= dir.length; i++) {
      const p = normalizePath(dir.slice(0, i).join("/"));
      if (!(await this.app.vault.adapter.exists(p))) await this.app.vault.adapter.mkdir(p);
    }
  }

  async push(k, title, text, lh, f, id) {
    const nid = id || await this.noteId(title);
    const r = await this.api("PUT", `/rooms/${this.settings.room}/vault/${nid}`, { title: this.enc(title), body: this.enc(text) });
    this.settings.known[k] = { local: lh, remote: r.ts || 0, title, id: nid, mtime: f ? f.stat.mtime : 0 };
  }

  async sync(loud) {
    if (!this.ready() || this._busy) { if (loud && !this.ready()) new Notice("Excoris Sync: paste your vault's connector link in the settings first."); return; }
    this._busy = true;
    const s = this.settings, known = s.known;
    const full = loud || !s.remoteTs || Date.now() - s.lastFull > FULL_EVERY;
    const c = { pushed: 0, pulled: 0, conflicts: 0, deleted: 0, files: 0, config: 0, held: 0 };
    const errors = [];
    try {
      // 1. what changed on excor.is (everything on a full sync)
      const list = await this.api("GET", `/rooms/${s.room}/vault` + (full ? "" : `?since=${Math.max(0, s.remoteTs - 5)}`));
      const remote = {}, unreadable = new Set();
      let ok = 0;
      for (const r of list) {
        try { const t = this.dec(r.title); remote[keyOf(safePath(t))] = { title: t, body: this.dec(r.body), ts: r.ts, id: r.note_id }; ok++; }
        catch (e) { unreadable.add(r.note_id); }
        s.remoteTs = Math.max(s.remoteTs, r.ts || 0);
      }
      if (unreadable.size && !ok) throw new Error("this connector link's key doesn't open the notes in that vault. Copy the link again from excor.is (nothing was changed).");
      // 2. renames made in Obsidian: drop the old note on excor.is; the new path is sent as a new note below
      for (const { from, to } of s.renames.splice(0)) {
        const k = known[from];
        try { if (k && k.id) await this.api("DELETE", `/rooms/${s.room}/vault/${k.id}`); } catch (e) { errors.push(`rename ${from}: ${e.message}`); }
        delete known[from]; delete remote[from];
        if (known[to]) delete known[to];
      }
      // 3. what's here
      const files = {};
      for (const f of this.app.vault.getMarkdownFiles()) {
        if (this.excluded(f.path) || CONFLICT.test(f.basename)) continue;
        files[keyOf(titleOf(f.path))] = f;
      }
      if (s.migrate && full) await this.migrate(files, remote, errors);
      // 4. a safety check before deleting anything here: never because a note couldn't be read, never many at once
      const keys = new Set([...Object.keys(remote), ...Object.keys(files), ...Object.keys(known)]);
      const goneThere = [...keys].filter((k) => full && files[k] && known[k] && !remote[k] && !unreadable.has(known[k].id));
      const allowLocalDeletes = goneThere.length <= Math.max(10, Object.keys(known).length * 0.25);
      if (!allowLocalDeletes) c.held = goneThere.length;
      for (const k of keys) {
        try { await this.syncNote(k, files[k], remote[k], known, full, unreadable, allowLocalDeletes, c); }
        catch (e) { errors.push(`${k}: ${e.message}`); }
      }
      // 5. attachments and (if turned on) settings, themes and plugins
      if (s.syncFiles || s.syncConfig) await this.syncFiles(full, allowLocalDeletes, c, errors);
      s.lastSync = Date.now(); if (full) s.lastFull = Date.now(); await this.saveData(s);
      const parts = [`${c.pushed} sent`, `${c.pulled} received`];
      if (c.files) parts.push(`${c.files} files`);
      if (c.deleted) parts.push(`${c.deleted} deleted`);
      if (c.conflicts) parts.push(`${c.conflicts} changed in both places (the other version is saved as a "(from Excoris …)" copy)`);
      if (c.held) parts.push(`${c.held} files are gone from excor.is but were NOT deleted here, because that's a lot at once. Check the vault on excor.is; to accept, sync again with "Sync now" after confirming in the settings`);
      if (c.config) parts.push(`${c.config} settings, theme or plugin files updated: reload Obsidian to use them`);
      if (errors.length) parts.push(`${errors.length} couldn't sync (first: ${errors[0].slice(0, 120)})`);
      if (loud || c.conflicts || c.held || c.config || errors.length) new Notice("Excoris Sync: " + parts.join(", ") + ".", c.held ? 15000 : 5000);
    } catch (e) {
      new Notice("Excoris Sync: " + e.message, 10000);
    } finally { this._busy = false; }
  }

  async migrate(files, remote, errors) {   // from 1.0: "Ideas" on excor.is is "Projects/Ideas.md" here -> rename it there
    const s = this.settings, known = s.known, byName = {};
    for (const f of Object.values(files)) (byName[f.basename.toLowerCase()] = byName[f.basename.toLowerCase()] || []).push(f);
    for (const k of Object.keys(remote)) {
      const same = byName[k] || [];
      if (k.includes("/") || files[k] || same.length !== 1) continue;
      const f = same[0], text = await this.app.vault.read(f);
      try {
        const nk = keyOf(titleOf(f.path));
        await this.push(nk, titleOf(f.path), text, await sha(text), f);
        await this.api("DELETE", `/rooms/${s.room}/vault/${remote[k].id}`);
        delete remote[k];
        remote[nk] = { title: titleOf(f.path), body: text, ts: known[nk].remote, id: known[nk].id };
      } catch (e) { errors.push(`move ${k}: ${e.message}`); }
    }
    s.migrate = false;
  }

  async syncNote(k, f, r, known, full, unreadable, allowLocalDeletes, c) {
    const s = this.settings, kn = known[k];
    if (kn && unreadable.has(kn.id)) return;                                  // can't read it: leave both sides alone
    const remoteThere = r ? true : (full ? false : !!(kn && kn.id));          // between full syncs, assume unchanged notes still exist
    const remoteChanged = !!(r && (!kn || r.ts !== kn.remote));
    let local = null, lh = null;
    if (f) {
      if (kn && kn.mtime === f.stat.mtime && kn.local) lh = kn.local;        // unchanged file: no need to read it
      else { local = await this.app.vault.read(f); lh = await sha(local); }
    }
    const localChanged = !!(f && (!kn || lh !== kn.local));
    if (!f && !remoteThere) { delete known[k]; return; }
    if (f && r && !localChanged && !remoteChanged) return;
    if (f && r) {
      if (local === null) local = await this.app.vault.read(f);
      if (local === r.body) { known[k] = { local: lh, remote: r.ts, title: r.title, id: r.id, mtime: f.stat.mtime }; return; }
    }
    if (kn && !f && remoteThere && !remoteChanged) {                         // deleted here: delete there (it stays in history)
      await this.api("DELETE", `/rooms/${s.room}/vault/${kn.id}`); delete known[k]; c.deleted++;
    } else if (kn && f && !remoteThere && !localChanged) {                    // deleted on excor.is: delete here (to trash)
      if (!allowLocalDeletes) return;
      await this.app.fileManager.trashFile(f); delete known[k]; c.deleted++;
    } else if (f && (!remoteThere || (localChanged && !remoteChanged))) {     // new or edited here: send it
      if (local === null) local = await this.app.vault.read(f);
      await this.push(k, (kn && kn.title) || titleOf(f.path), local, lh, f, kn && kn.id); c.pushed++;
    } else if (r && (!f || (remoteChanged && !localChanged))) {               // new or edited on excor.is: bring it here
      if (f) {
        await this.app.vault.process(f, () => r.body);
        known[k] = { local: await sha(r.body), remote: r.ts, title: r.title, id: r.id, mtime: f.stat.mtime }; c.pulled++;
        return;
      }
      let path = normalizePath(safePath(r.title) + ".md");
      await this.ensureFolder(path);
      if (this.app.vault.getAbstractFileByPath(path)) path = normalizePath(safePath(r.title) + " (excor.is).md");
      const nf = await this.app.vault.create(path, r.body);
      delete known[k];
      known[keyOf(titleOf(nf.path))] = { local: await sha(r.body), remote: r.ts, title: r.title, id: r.id, mtime: nf.stat.mtime };
      c.pulled++;
    } else if (f && r && localChanged && remoteChanged) {                     // changed in both: keep both, never overwrite
      const name = normalizePath(`${titleOf(f.path)} (from Excoris ${new Date(r.ts * 1000).toISOString().slice(0, 10)}).md`);
      if (!this.app.vault.getAbstractFileByPath(name)) await this.app.vault.create(name, r.body);
      if (local === null) local = await this.app.vault.read(f);
      await this.push(k, r.title, local, lh, f, r.id);                        // this device's version wins on excor.is
      c.conflicts++;
    }
  }

  // ---------- attachments and settings ----------

  async localFiles() {
    const out = {}, s = this.settings, cfg = this.app.vault.configDir;
    if (s.syncFiles) {
      for (const f of this.app.vault.getFiles()) {
        if (f.extension === "md" || this.excluded(f.path) || CONFLICT.test(f.name) || f.stat.size > MAX_FILE) continue;
        out[f.path] = { path: f.path, stat: f.stat };
      }
    }
    if (s.syncConfig) {
      const add = async (p) => { const st = await this.app.vault.adapter.stat(p); if (st && st.type === "file" && st.size <= MAX_FILE) out["@config/" + p.slice(cfg.length + 1)] = { path: p, stat: st, config: true }; };
      for (const n of CONFIG_FILES) if (await this.app.vault.adapter.exists(`${cfg}/${n}`)) await add(`${cfg}/${n}`);
      for (const dir of ["themes", "snippets"]) {
        if (!(await this.app.vault.adapter.exists(`${cfg}/${dir}`))) continue;
        const walk = async (d) => { const l = await this.app.vault.adapter.list(d); for (const f of l.files) await add(f); for (const sub of l.folders) await walk(sub); };
        await walk(`${cfg}/${dir}`);
      }
      if (await this.app.vault.adapter.exists(`${cfg}/plugins`)) {
        for (const pdir of (await this.app.vault.adapter.list(`${cfg}/plugins`)).folders) {
          const id = pdir.split("/").pop();
          for (const n of PLUGIN_FILES) {
            if (id === OWN_ID && n === "data.json") continue;                 // this plugin's settings hold the vault key
            if (await this.app.vault.adapter.exists(`${pdir}/${n}`)) await add(`${pdir}/${n}`);
          }
        }
      }
    }
    return out;
  }

  localPath(rel) { return rel.startsWith("@config/") ? `${this.app.vault.configDir}/${rel.slice(8)}` : rel; }

  async syncFiles(full, allowLocalDeletes, c, errors) {
    const s = this.settings, kf = s.knownFiles;
    const res = await this.api("GET", `/rooms/${s.room}/vault-files`);
    const remote = {}, unreadable = new Set();
    for (const r of res.files) {
      try { remote[this.dec(r.path)] = r; } catch (e) { unreadable.add(r.file_id); }
    }
    const here = await this.localFiles();
    const wanted = (rel) => (rel.startsWith("@config/") ? s.syncConfig : s.syncFiles);
    const keys = new Set([...Object.keys(here), ...Object.keys(remote), ...Object.keys(kf)]);
    for (const rel of keys) {
      if (!wanted(rel)) continue;
      try {
        const h = here[rel], r = remote[rel], kn = kf[rel];
        if (kn && unreadable.has(kn.id)) continue;
        const stamp = h ? `${h.stat.mtime}:${h.stat.size}` : null;
        const localChanged = !!(h && (!kn || kn.local !== stamp));
        const remoteChanged = !!(r && (!kn || kn.remote !== r.ts));
        if (h && r && !localChanged && !remoteChanged) continue;
        if (!h && !r) { delete kf[rel]; continue; }
        if (kn && !h && r && !remoteChanged) {                                // deleted here: delete there
          await this.api("DELETE", `/rooms/${s.room}/vault-files/${kn.id}`); delete kf[rel]; c.deleted++;
        } else if (kn && h && !r && !localChanged) {                          // deleted on excor.is: delete here
          if (!allowLocalDeletes) continue;
          if (h.config) await this.app.vault.adapter.remove(h.path);
          else { const f = this.app.vault.getAbstractFileByPath(h.path); if (f) await this.app.fileManager.trashFile(f); }
          delete kf[rel]; c.deleted++;
        } else if (h && (!r || (localChanged && !remoteChanged) || (h.config && localChanged))) {   // send it
          const data = new Uint8Array(await this.app.vault.adapter.readBinary(h.path));
          const id = (kn && kn.id) || await this.fileId(rel);
          const put = await this.api("PUT", `/rooms/${s.room}/vault-files/${id}`, { path: this.enc(rel), data: this.encBytes(data), size: data.length });
          kf[rel] = { id, local: stamp, remote: put.ts }; c.files++;
        } else if (r && (!h || (remoteChanged && !localChanged))) {          // bring it here
          const got = await this.api("GET", `/rooms/${s.room}/vault-files/${r.file_id}`);
          const bytes = this.decBytes(got.data), path = normalizePath(this.localPath(rel));
          await this.ensureFolder(path);
          await this.app.vault.adapter.writeBinary(path, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
          const st = await this.app.vault.adapter.stat(path);
          kf[rel] = { id: r.file_id, local: `${st.mtime}:${st.size}`, remote: r.ts };
          if (rel.startsWith("@config/")) c.config++; else c.files++;
        } else if (h && r && localChanged && remoteChanged) {                 // changed in both: keep both
          const got = await this.api("GET", `/rooms/${s.room}/vault-files/${r.file_id}`);
          const bytes = this.decBytes(got.data), dot = rel.lastIndexOf(".");
          const copy = normalizePath(`${dot > 0 ? rel.slice(0, dot) : rel} (from Excoris ${new Date(r.ts * 1000).toISOString().slice(0, 10)})${dot > 0 ? rel.slice(dot) : ""}`);
          if (!(await this.app.vault.adapter.exists(copy))) await this.app.vault.adapter.writeBinary(copy, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
          const data = new Uint8Array(await this.app.vault.adapter.readBinary(h.path));
          const put = await this.api("PUT", `/rooms/${s.room}/vault-files/${r.file_id}`, { path: this.enc(rel), data: this.encBytes(data), size: data.length });
          kf[rel] = { id: r.file_id, local: stamp, remote: put.ts }; c.conflicts++;
        }
      } catch (e) { errors.push(`${rel}: ${e.message}`); }
    }
  }
};

class HistoryModal extends Modal {
  constructor(app, plugin, file) { super(app); this.plugin = plugin; this.file = file; }
  async onOpen() {
    const p = this.plugin, el = this.contentEl;
    this.setTitle ? this.setTitle("Version history") : el.createEl("h3", { text: "Version history" });
    el.createEl("p", { text: this.file.path, cls: "setting-item-description" });
    const k = keyOf(titleOf(this.file.path)), kn = p.settings.known[k];
    const id = (kn && kn.id) || await p.noteId(titleOf(this.file.path));
    let versions = [];
    try { versions = await p.api("GET", `/rooms/${p.settings.room}/vault/${id}/versions`); }
    catch (e) { el.createEl("p", { text: "Couldn't load the history: " + e.message }); return; }
    if (!versions.length) { el.createEl("p", { text: "No earlier versions yet. Each time this note changes, the version it replaces is kept for a year." }); return; }
    const preview = el.createEl("pre", { cls: "excoris-preview" });
    preview.style.cssText = "max-height:240px;overflow:auto;white-space:pre-wrap;display:none";
    for (const v of versions) {
      let body = "";
      try { body = p.dec(v.body); } catch (e) { continue; }
      new Setting(el).setName(when(v.ts)).setDesc((v.deleted ? "Deleted after this version. " : "") + `${body.length} characters` + (v.by ? ` · by ${v.by}` : ""))
        .addButton((b) => b.setButtonText("Show").onClick(() => { preview.style.display = "block"; preview.setText(body); }))
        .addButton((b) => b.setButtonText("Restore").setCta().onClick(async () => {
          await this.app.vault.process(this.file, () => body);
          new Notice("Restored the version from " + when(v.ts) + ". It syncs on the next sync."); this.close();
        }));
    }
  }
  onClose() { this.contentEl.empty(); }
}

class DeletedModal extends Modal {
  constructor(app, plugin) { super(app); this.plugin = plugin; }
  async onOpen() {
    const p = this.plugin, el = this.contentEl;
    this.setTitle ? this.setTitle("Recover deleted notes") : el.createEl("h3", { text: "Recover deleted notes" });
    let gone = [];
    try { gone = await p.api("GET", `/rooms/${p.settings.room}/vault-deleted`); }
    catch (e) { el.createEl("p", { text: "Couldn't load them: " + e.message }); return; }
    if (!gone.length) { el.createEl("p", { text: "No deleted notes from the last year." }); return; }
    for (const g of gone) {
      let title = "", body = "";
      try { title = p.dec(g.title); body = p.dec(g.body); } catch (e) { continue; }
      new Setting(el).setName(title).setDesc("Deleted " + when(g.deleted_at))
        .addButton((b) => b.setButtonText("Restore").setCta().onClick(async () => {
          let path = normalizePath(safePath(title) + ".md");
          await p.ensureFolder(path);
          if (this.app.vault.getAbstractFileByPath(path)) path = normalizePath(safePath(title) + " (restored).md");
          await this.app.vault.create(path, body);
          b.setDisabled(true); b.setButtonText("Restored");
        }));
    }
  }
  onClose() { this.contentEl.empty(); }
}

class SyncTab extends PluginSettingTab {
  constructor(app, plugin) { super(app, plugin); this.plugin = plugin; }
  display() {
    const el = this.containerEl, s = this.plugin.settings; el.empty();
    new Setting(el).setName("New to Excoris?").setDesc("Make a free Exodus Vault on excor.is first (no email or password needed), then copy its connector link and paste it below.")
      .addButton((b) => b.setButtonText("Open excor.is").setCta().onClick(() => window.open(SETUP_URL)));
    el.createEl("p", { text: "On excor.is, open your vault, go to AIs & links, and copy the connector link for an AI that's in this vault. Paste it here. It holds the vault key: everything is encrypted on this device with it before it's sent." });
    el.createEl("p", { cls: "mod-warning", text: "Keep it private: the link and key are saved in this vault's plugin settings file (data.json). It is never synced. If you back up this vault with git, iCloud or a shared folder, exclude that file." });
    new Setting(el).setName("Connector link").setDesc("Looks like https://excor.is/c/agt_…/12/…/mcp")
      .addText((t) => t.setPlaceholder("https://excor.is/c/…/mcp").setValue(s.link).onChange(async (v) => {
        const m = v.trim().match(/^(https?:\/\/[^/]+)\/c\/([^/]+)\/(\d+)\/([^/]+)\/mcp/);
        s.link = v.trim();
        if (m) { s.base = m[1]; s.token = m[2]; s.room = +m[3]; s.key = m[4]; s.known = {}; s.knownFiles = {}; s.remoteTs = 0; s.lastFull = 0; this.plugin._hk = null; }
        await this.plugin.saveData(s);
      }));
    new Setting(el).setName("Sync attachments").setDesc("Images, PDFs, audio and any other files in the vault, up to 25 MB each.")
      .addToggle((t) => t.setValue(s.syncFiles).onChange(async (v) => { s.syncFiles = v; await this.plugin.saveData(s); }));
    new Setting(el).setName("Sync settings, themes and plugins").setDesc("Appearance, hotkeys, core plugin settings, themes, CSS snippets, and community plugins with their settings, so every device matches. Reload Obsidian after changes arrive. Only turn this on for devices you trust: it installs the same plugins everywhere.")
      .addToggle((t) => t.setValue(s.syncConfig).onChange(async (v) => { s.syncConfig = v; await this.plugin.saveData(s); }));
    new Setting(el).setName("Sync every (minutes)").addText((t) => t.setValue(String(s.everyMinutes)).onChange(async (v) => {
      s.everyMinutes = Math.max(1, +v || 5); await this.plugin.saveData(s); this.plugin.schedule(); }));
    new Setting(el).setName("Folders to keep private").setDesc("One folder per line. Notes and files in these folders never leave this device.")
      .addTextArea((t) => t.setPlaceholder("Journal\nPrivate/Health").setValue(s.excluded.join("\n")).onChange(async (v) => {
        s.excluded = v.split("\n").map((x) => x.trim().replace(/^\/|\/$/g, "")).filter(Boolean); await this.plugin.saveData(s); }));
    new Setting(el).setName("Connect your AI").setDesc("Opens excor.is with the connector address to add in Claude, ChatGPT or another AI app. "
      + "When the app asks you to sign in, pick an AI that's in this vault. Nothing secret is shown or copied here.")
      .addButton((b) => b.setButtonText("Connect your AI").onClick(() => window.open(CONNECT_URL)));
    new Setting(el).setName("Sync now").addButton((b) => b.setButtonText("Sync").onClick(() => this.plugin.sync(true)));
    new Setting(el).setName("Version history").setDesc("Every earlier version of a note is kept for a year. Open a note and run \"Show version history of this note\", or recover deleted notes here.")
      .addButton((b) => b.setButtonText("Recover deleted notes").onClick(() => new DeletedModal(this.app, this.plugin).open()));
    el.createEl("p", { text: s.lastSync ? "Last sync: " + new Date(s.lastSync).toLocaleString() : "Not synced yet." });
  }
}
