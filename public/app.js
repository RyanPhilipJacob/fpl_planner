"use strict";

// ---------- Helpers ----------------------------------------------------------------

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (s) => String(s).replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const f1 = (x) => Number(x).toFixed(1);
const money = (x) => `£${Number(x).toFixed(1)}m`;
const POS_LABEL = { GKP: "GK", DEF: "DEF", MID: "MID", FWD: "FWD" };

// Kit colours: [shirt, sleeves/trim].
const KITS = {
  ARS: ["#EF0107", "#ffffff"], AVL: ["#670E36", "#95BFE5"], BOU: ["#DA291C", "#111111"],
  BRE: ["#E30613", "#ffffff"], BHA: ["#0057B8", "#ffffff"], CHE: ["#034694", "#ffffff"],
  COV: ["#59CBE8", "#ffffff"], CRY: ["#1B458F", "#C4122E"], EVE: ["#003399", "#ffffff"],
  FUL: ["#ffffff", "#111111"], HUL: ["#F5A12D", "#111111"], IPS: ["#0044A9", "#ffffff"],
  LEE: ["#ffffff", "#1D428A"], LIV: ["#C8102E", "#ffffff"], MCI: ["#6CABDD", "#ffffff"],
  MUN: ["#DA291C", "#FBE122"], NEW: ["#241F20", "#ffffff"], NFO: ["#DD0000", "#ffffff"],
  TOT: ["#ffffff", "#132257"], SUN: ["#EB172B", "#ffffff"],
};
const GK_KIT = ["#2bd47d", "#0b1020"];

function shirt(team, pos) {
  const [body, trim] = pos === "GKP" ? GK_KIT : (KITS[team] || ["#64748b", "#ffffff"]);
  return `<svg class="shirt" viewBox="0 0 64 60" aria-hidden="true">
    <path d="M22 4 L10 9 L2 22 L11 28 L15 23 L15 57 L49 57 L49 23 L53 28 L62 22 L54 9 L42 4 Q32 12 22 4 Z"
      fill="${body}" stroke="rgba(0,0,0,.35)" stroke-width="1.5"/>
    <path d="M2 22 L11 28 L15 23 L13 15 Z M62 22 L53 28 L49 23 L51 15 Z" fill="${trim}" opacity=".9"/>
    <path d="M22 4 Q32 12 42 4" fill="none" stroke="${trim}" stroke-width="3"/>
  </svg>`;
}

// Official player photos from the Premier League's image server, layered over the kit
// so a player without a photo (or a slow connection) still shows his shirt.
const PHOTO_URLS = [
  (c) => `https://resources.premierleague.com/premierleague25/photos/players/110x140/${c}.png`,
  (c) => `https://resources.premierleague.com/premierleague/photos/players/110x140/p${c}.png`,
];
const photoOk = new Map();   // code -> index of the URL that loaded, so re-renders don't flash
const photoBad = new Set();  // codes with no photo anywhere

function face(p, cls = "") {
  const code = p.code ?? db.byId?.get(p.id)?.code;  // only called after the data has loaded
  const [body, trim] = KITS[p.team] || ["#64748b", "#ffffff"];
  const known = photoOk.get(code);
  const img = code && !photoBad.has(code)
    ? `<img src="${PHOTO_URLS[known ?? 0](code)}" alt="" loading="lazy" decoding="async" data-code="${code}" data-try="${known ?? 0}"
         onload="facePhotoLoaded(this)" onerror="facePhotoFailed(this)">`
    : "";
  return `<span class="face ${cls}${known != null ? " has-photo" : ""}" style="--kit:${body};--trim:${trim}">${shirt(p.team, p.pos)}${img}</span>`;
}
function facePhotoLoaded(img) {
  photoOk.set(Number(img.dataset.code), Number(img.dataset.try));
  img.parentNode.classList.add("has-photo");
}
function facePhotoFailed(img) {
  const code = Number(img.dataset.code), next = Number(img.dataset.try) + 1;
  if (next < PHOTO_URLS.length) { img.dataset.try = next; img.src = PHOTO_URLS[next](code); return; }
  photoBad.add(code);
  img.parentNode.classList.remove("has-photo");
  img.remove();
}

const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem("fpl:" + k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem("fpl:" + k, JSON.stringify(v)); } catch { /* private mode */ } },
};

// ---------- xP for one match, with the user's overrides ----------------------------------
// Mirrors fpl_data.project_points for a single match, so editing a value updates xP here.

const GOAL_PTS = { GKP: 6, DEF: 6, MID: 5, FWD: 4 };
const CS_PTS = { GKP: 4, DEF: 4, MID: 1, FWD: 0 };
const ASSIST_PTS = 3, DC_PTS = 2;
const FIELDS = ["xmin", "xg", "xa", "cs", "dc"];   // what the user can override

function poissonAtLeast(mu, k) {
  let term = Math.exp(-mu), below = 0;
  for (let i = 0; i < k; i++) { below += term; term *= mu / (i + 1); }
  return Math.max(0, 1 - below);
}

// Expected full sets of `size` when the count is Poisson(mu): FPL gives 1 point per 3 saves.
function expectedFullSets(mu, size) {
  let term = Math.exp(-mu), total = 0;
  for (let i = 1; i <= 40; i++) { term *= mu / i; total += Math.floor(i / size) * term; }
  return total;
}

// Overrides: "playerId:gw:slot" -> {xmin, xg, xa, cs, dc}, saved in this browser.
let overrides = store.get("overrides", {});
const ovKey = (pid, f) => `${pid}:${f.gw}:${f.slot}`;
const allKey = (pid) => `${pid}:all`;   // baseline for every match in the window
// A match's effective overrides: the all-gameweeks baseline, then that match's own values.
const mergedOv = (pid, f) => ({ ...(overrides[allKey(pid)] || {}), ...(overrides[ovKey(pid, f)] || {}) });
const hasOv = (pid, f) => Boolean(overrides[allKey(pid)] || overrides[ovKey(pid, f)]);
const saveOverrides = () => store.set("overrides", overrides);

// Model values for a match, after any overrides. Overriding minutes means "he plays this
// long": he's certain to play, and gets 60+ points if it's 60 or more.
function matchValues(player, f, ov = mergedOv(player.id, f)) {
  const k = f.in;
  let pp = k.pp, p60 = k.p60, am = k.am;
  if (ov.xmin != null) { pp = ov.xmin > 0 ? 1 : 0; am = ov.xmin; p60 = ov.xmin >= 60 ? 1 : 0; }
  const m = pp * am;
  const v = {
    xmin: m,
    xg: ov.xg ?? k.g90 * m / 90,
    xa: ov.xa ?? k.a90 * m / 90,
    cs: ov.cs ?? f.cs,
    dc: k.thr == null ? null : (ov.dc ?? pp * poissonAtLeast(k.dc90 * am / 90, k.thr)),
  };
  const pos = player.pos;
  const attack = pos === "GKP" ? 0 : GOAL_PTS[pos] * v.xg + ASSIST_PTS * v.xa;
  // Goals conceded count for as long as he's on the pitch, with no 60-minute rule.
  const conceded = pos === "GKP" || pos === "DEF" ? pp * expectedFullSets(k.lam * am / 90, 2) : 0;
  const saves = pos === "GKP" ? pp * expectedFullSets(k.s90 * am / 90, 3) : 0;
  const bonus = (k.b90 + v.cs * (k.bcs90 - k.b90)) * m / 90;   // keepers get most of theirs in clean sheets
  v.xp = 2 * p60 + (pp - p60) + attack + p60 * CS_PTS[pos] * v.cs - conceded
    + DC_PTS * (v.dc ?? 0) + saves + bonus;
  return v;
}

// Recompute a player's gameweek xP and totals wherever he has overrides.
function applyOverrides(player) {
  if (!player.base) player.base = { gw_xp: [...player.gw_xp] };
  player.gw_xp = db.data.gws.map((g, i) => {
    const ms = player.fixtures.filter((f) => f.gw === g && f.in);
    if (!ms.some((f) => hasOv(player.id, f))) return player.base.gw_xp[i];
    return ms.reduce((sum, f) => sum + matchValues(player, f).xp, 0);
  });
  player.xp = player.gw_xp.reduce((a, b) => a + b, 0);
  player.xp_gw = player.xp / db.data.horizon;
  player.xppm = player.price > 0 ? player.xp / player.price : 0;  // expected points per £1m
}

function applyAllOverrides() {
  // Forget overrides for gameweeks that have been played.
  for (const key of Object.keys(overrides)) {
    if (Number(key.split(":")[1]) < db.data.gw) delete overrides[key];
  }
  saveOverrides();
  db.data.players.forEach(applyOverrides);
  const n = Object.keys(overrides).length;
  $("#ovr-bar").hidden = n === 0;
  $("#ovr-count").textContent = $("#ovr-title").textContent = `${n} override${n === 1 ? "" : "s"} active`;
}

// One cell per gameweek: the player's xP, shaded brighter for a better gameweek, with the
// opponent(s) underneath. Blank gameweeks show a dash. Edited cells get a corner mark.
const HEAT_LOW = 3.5, HEAT_HIGH = 7.5;   // xP that maps to the darkest / brightest shade
function gwCell(xp, fixtures, pid, gw) {
  if (!fixtures.length) return `<td class="gw blank">–</td>`;
  const t = Math.min(1, Math.max(0, (xp - HEAT_LOW) / (HEAT_HIGH - HEAT_LOW)));
  const opp = fixtures.map((f) => `${esc(f.opp)} ${f.home ? "H" : "A"}`).join(" + ");
  const edited = fixtures.some((f) => hasOv(pid, f));
  return `<td class="gw${t > 0.66 ? " hot" : ""}${edited ? " edited" : ""}" style="--t:${t.toFixed(3)}" data-pid="${pid}" data-gw="${gw}">
    <b>${f1(xp)}</b><span>${opp}</span></td>`;
}

// ---------- Match details box (hover a gameweek cell) ---------------------------------------

const pct = (x) => `${Math.round(x * 100)}%`;
const tip = document.createElement("div");
tip.className = "tip";
tip.hidden = true;
document.body.appendChild(tip);

function tipHtml(player, gw) {
  const i = db.data.gws.indexOf(gw);
  const matches = player.fixtures.filter((f) => f.gw === gw);
  return `<div class="tip-head"><b>${esc(player.name)}</b> · GW${gw}<span>${f1(player.gw_xp[i])} xP</span></div>` +
    matches.map((f) => {
      if (!f.in) return `<div class="tip-match">${esc(f.opp)} (${f.home ? "H" : "A"})</div>`;
      const ov = mergedOv(player.id, f);
      const v = matchValues(player, f);
      const mark = (k) => ov[k] != null ? ` class="ov"` : "";
      return `
      <div class="tip-match">${esc(f.opp)} (${f.home ? "H" : "A"}) <i class="fdr-${f.fdr}">FDR ${f.fdr}</i></div>
      <dl>
        <dt>xMins</dt><dd${mark("xmin")}>${Math.round(v.xmin)}</dd>
        ${player.pos === "GKP" ? "" : `<dt>xG</dt><dd${mark("xg")}>${v.xg.toFixed(2)}</dd>
        <dt>xA</dt><dd${mark("xa")}>${v.xa.toFixed(2)}</dd>`}
        <dt>Clean sheet</dt><dd${mark("cs")}>${pct(v.cs)}</dd>
        ${v.dc == null ? "" : `<dt>DefCon hit</dt><dd${mark("dc")}>${v.dc < 0.005 && v.dc > 0 ? "<1%" : pct(v.dc)}</dd>`}
      </dl>`;
    }).join("") +
    `<div class="tip-foot">Click to edit${matches.some((f) => hasOv(player.id, f)) ? " · edited values in green" : ""}</div>`;
}

// Whole-player box (budget search): his next gameweeks with each match's details.
function playerTipHtml(player) {
  const outfield = player.pos !== "GKP";
  const rows = db.data.gws.map((g, i) => {
    const ms = player.fixtures.filter((f) => f.gw === g);
    if (!ms.length) return `<tr><td>GW${g}</td><td colspan="${outfield ? 7 : 5}" class="muted">No match</td></tr>`;
    return ms.map((f, k) => {
      const v = f.in ? matchValues(player, f) : null;
      const edited = hasOv(player.id, f) ? " ov" : "";
      return `<tr>
        <td>${k ? "" : `GW${g}`}</td>
        <td><i class="fdr-${f.fdr}">${esc(f.opp)} ${f.home ? "H" : "A"}</i></td>
        <td class="num${edited}">${k ? "" : `<b>${f1(player.gw_xp[i])}</b>`}</td>
        ${v ? `<td class="num">${Math.round(v.xmin)}</td>
        ${outfield ? `<td class="num">${v.xg.toFixed(2)}</td><td class="num">${v.xa.toFixed(2)}</td>` : ""}
        <td class="num">${pct(v.cs)}</td>
        <td class="num">${v.dc == null ? "–" : v.dc < 0.005 && v.dc > 0 ? "<1%" : pct(v.dc)}</td>`
        : `<td colspan="${outfield ? 5 : 3}"></td>`}
      </tr>`;
    }).join("");
  }).join("");
  return `<div class="tip-head tip-head-face">${face(player, "face-lg")}<div><b>${esc(player.name)}</b><br>${esc(player.team)} · ${POS_LABEL[player.pos]} · ${money(player.price)}</div>
      <span>${f1(player.xp)} xP</span></div>
    <div class="tip-sub">Form ${f1(player.form)} · PPG ${f1(player.ppg)} · Selected ${f1(player.selected)}%${statusText(player)}</div>
    <table class="tip-table">
      <thead><tr><th>GW</th><th>Opp</th><th class="num">xP</th><th class="num">xMins</th>
        ${outfield ? `<th class="num">xG</th><th class="num">xA</th>` : ""}<th class="num">CS</th><th class="num">DefCon</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>`;
}

function statusText(p) {
  if (p.status === "a") return "";
  if (p.chance === 0 || (["i", "s", "u", "n"].includes(p.status) && p.chance == null)) return " · <em class=\"warn\">unavailable</em>";
  return ` · <em class="warn">${p.chance ?? "?"}% to play</em>`;
}

function showPlayerTip(el, x, y) {
  const player = db.byId.get(Number(el.dataset.player));
  if (!player || !editor.hidden) return;
  tip.innerHTML = playerTipHtml(player);
  tip.hidden = false;
  placeBox(tip, x, y);
}

function placeBox(box, x, y) {
  const pad = 14, w = box.offsetWidth, h = box.offsetHeight;
  let left = x + pad, top = y + pad;
  if (left + w > innerWidth - 8) left = x - w - pad;
  if (top + h > innerHeight - 8) top = y - h - pad;
  box.style.left = `${Math.max(8, left)}px`;
  box.style.top = `${Math.max(8, top)}px`;
}

function showTip(cell, x, y) {
  const player = db.byId.get(Number(cell.dataset.pid));
  if (!player || !editor.hidden) return;
  tip.innerHTML = tipHtml(player, Number(cell.dataset.gw));
  tip.hidden = false;
  placeBox(tip, x, y);
}

// ---------- Override editor (click a gameweek cell) ------------------------------------------

const editor = document.createElement("form");
editor.className = "tip editor";
editor.hidden = true;
editor.autocomplete = "off";
document.body.appendChild(editor);
let editing = null;   // {player, gw}

// Each field: label, how to show the model value, how to read the input back.
const EDIT_FIELDS = {
  xmin: { label: "xMins", step: "1", show: (v) => Math.round(v), read: (x) => Math.min(90, Math.max(0, x)) },
  xg: { label: "xG", step: "0.01", show: (v) => v.toFixed(2), read: (x) => Math.max(0, x) },
  xa: { label: "xA", step: "0.01", show: (v) => v.toFixed(2), read: (x) => Math.max(0, x) },
  cs: { label: "Clean sheet %", step: "1", show: (v) => Math.round(v * 100), read: (x) => Math.min(100, Math.max(0, x)) / 100 },
  dc: { label: "DefCon hit %", step: "0.1", show: (v) => +(v * 100).toFixed(1), read: (x) => Math.min(100, Math.max(0, x)) / 100 },
};

function fieldsFor(player, f) {
  return FIELDS.filter((k) => !(player.pos === "GKP" && (k === "xg" || k === "xa")) && !(k === "dc" && f.in.thr == null));
}

function readEditor() {
  // Overrides as typed so far, per match key; empty inputs mean "use the model".
  const out = {};
  for (const input of editor.querySelectorAll("input[data-key]")) {
    if (input.value.trim() === "" || isNaN(Number(input.value))) continue;
    (out[input.dataset.key] ||= {})[input.dataset.field] = EDIT_FIELDS[input.dataset.field].read(Number(input.value));
  }
  return out;
}

// The editor works on one gameweek (mode "gw") or on the player's baseline for every
// match in the window (mode "all"). A single match's own values beat the baseline.
function editorMatches() {
  const { player, gw, mode } = editing;
  return player.fixtures.filter((f) => f.in && (mode === "all" || f.gw === gw));
}

function updateEditorPreview() {
  const { player, mode } = editing, typed = readEditor();
  const total = editorMatches().reduce((sum, f) => {
    const ov = mode === "all"
      ? { ...(typed[allKey(player.id)] || {}), ...(overrides[ovKey(player.id, f)] || {}) }
      : { ...(overrides[allKey(player.id)] || {}), ...(typed[ovKey(player.id, f)] || {}) };
    return sum + matchValues(player, f, ov).xp;
  }, 0);
  editor.querySelector(".ed-xp").textContent =
    mode === "all" ? `${f1(total)} xP over ${db.data.horizon} GWs` : `${f1(total)} xP`;
}

function fieldInputs(player, f, key, current, model) {
  return `<div class="ed-grid">${fieldsFor(player, f).map((k) => {
    const F = EDIT_FIELDS[k];
    const val = current[k] == null ? "" : F.show(current[k]);
    return `<label>${F.label}<input type="number" step="${F.step}" min="0" data-key="${key}" data-field="${k}"
      value="${val}" placeholder="${model[k] == null ? "" : F.show(model[k])}"></label>`;
  }).join("")}</div>`;
}

// The model's average per match over the window: the grey values for "all gameweeks".
function windowModel(player) {
  const vals = player.fixtures.filter((f) => f.in).map((f) => matchValues(player, f, {}));
  return Object.fromEntries(FIELDS.map((k) => {
    const xs = vals.map((v) => v[k]).filter((x) => x != null);
    return [k, xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null];
  }));
}

function renderEditor() {
  const { player, gw, mode } = editing;
  const matches = editorMatches();
  let body;
  if (mode === "all") {
    body = `<div class="tip-match">Every match, GW${db.data.gws[0]}–GW${db.data.gws.at(-1)}</div>` +
      fieldInputs(player, matches[0], allKey(player.id), overrides[allKey(player.id)] || {}, windowModel(player)) +
      `<p class="ed-hint">Applies to every match in the next ${db.data.horizon} gameweeks; grey values are the model's average per match. xMins keeps each fixture's xG and xA difference; typing xG or xA sets that exact value for every match. A value set for a single gameweek still wins for that gameweek.</p>`;
  } else {
    const base = overrides[allKey(player.id)] || {};
    body = matches.map((f) => {
      const key = ovKey(player.id, f);
      return `<div class="tip-match">${esc(f.opp)} (${f.home ? "H" : "A"}) <i class="fdr-${f.fdr}">FDR ${f.fdr}</i></div>` +
        fieldInputs(player, f, key, overrides[key] || {}, matchValues(player, f, base));
    }).join("") +
      `<p class="ed-hint">Leave a box empty to use the model's value (shown in grey${Object.keys(base).length ? ", including your all-gameweeks values" : ""}). Setting xMins assumes he plays that long.</p>`;
  }
  editor.innerHTML = `<div class="tip-head"><b>${esc(player.name)}</b><span class="ed-xp"></span></div>
    <div class="seg ed-tabs">
      ${gw ? `<button type="button" data-mode="gw" class="${mode === "gw" ? "active" : ""}">GW${gw} only</button>` : ""}
      <button type="button" data-mode="all" class="${mode === "all" ? "active" : ""}">All ${db.data.horizon} GWs</button>
    </div>` + body +
    `<div class="ed-actions">
       <button type="button" class="btn-link" data-act="reset">Reset</button>
       <button type="button" class="btn-ghost-sm" data-act="cancel">Cancel</button>
       <button type="submit" class="btn-load">Save</button>
     </div>`;
  updateEditorPreview();
}

// Open from a gameweek cell (that gameweek) or from a player's name (all gameweeks).
function openEditor(player, gw, mode, rect) {
  if (!player || !player.fixtures.some((f) => f.in)) return;
  if (mode === "gw" && !player.fixtures.some((f) => f.in && f.gw === gw)) return;
  editing = { player, gw, mode };
  tip.hidden = true;
  renderEditor();
  editor.hidden = false;
  placeBox(editor, rect.right - 10, rect.top);
  editor.querySelector("input")?.focus();
}

function closeEditor() { editor.hidden = true; editing = null; }

function commitEditor(typed) {
  const { player, mode } = editing;
  const keys = mode === "all" ? [allKey(player.id)] : editorMatches().map((f) => ovKey(player.id, f));
  for (const key of keys) {
    if (typed[key] && Object.keys(typed[key]).length) overrides[key] = typed[key]; else delete overrides[key];
  }
  closeEditor();
  overridesChanged();
}

editor.addEventListener("input", updateEditorPreview);
editor.addEventListener("submit", (e) => { e.preventDefault(); commitEditor(readEditor()); });
editor.addEventListener("click", (e) => {
  // Clicks inside the editor never count as "clicking away" (switching tabs redraws it,
  // which detaches the clicked button before the page-wide handler would see it).
  e.stopPropagation();
  const mode = e.target.dataset?.mode;
  if (mode && mode !== editing.mode) {
    // Switching tabs keeps nothing typed: each tab edits its own values.
    editing.mode = mode;
    renderEditor();
    editor.querySelector("input")?.focus();
    return;
  }
  const act = e.target.dataset?.act;
  if (act === "reset") commitEditor({});
  if (act === "cancel") closeEditor();
});
editor.addEventListener("keydown", (e) => { if (e.key === "Escape") closeEditor(); });

// ---------- All overrides (click "7 overrides active") ----------------------------------------
// Every override in one list, by player. Changes apply as soon as a box is left.

const ovrPop = $("#ovr-pop"), ovrList = $("#ovr-list");

// What an override key points at: the player and, unless it covers all gameweeks, the match.
function ovTarget(key) {
  const [pid, gw, slot] = key.split(":");
  const player = db.byId.get(Number(pid)), all = gw === "all";
  const matches = (player?.fixtures || []).filter((f) => f.in && (all || (f.gw === Number(gw) && f.slot === Number(slot))));
  return { player, gw, all, matches };
}

// The grey values, and his xP by the model alone and with the overrides.
function ovNumbers({ player, all, matches }) {
  const sum = (ov) => matches.reduce((t, f) => t + matchValues(player, f, ov?.(f)).xp, 0);
  return {
    model: all ? windowModel(player) : matchValues(player, matches[0], overrides[allKey(player.id)] || {}),
    xp: `${f1(sum(() => ({})))} → <b>${f1(sum())}</b> xP`,
  };
}

function renderOvrPop() {
  const byPlayer = new Map();
  for (const key of Object.keys(overrides)) {
    const pid = Number(key.split(":")[0]);
    byPlayer.set(pid, [...(byPlayer.get(pid) || []), key]);
  }
  // By name; players who have left the game go last.
  const name = (pid) => db.byId.get(pid)?.name ?? "";
  const order = (key) => { const [, gw, slot] = key.split(":"); return gw === "all" ? -1 : Number(gw) * 10 + Number(slot); };
  ovrList.innerHTML = [...byPlayer].sort((a, b) => !name(a[0]) - !name(b[0]) || name(a[0]).localeCompare(name(b[0]))).map(([pid, keys]) => {
    const p = db.byId.get(pid);
    return `<section class="ovr-player">
      <div class="ovr-who">${p ? `${face(p, "face-sm")}<b>${esc(p.name)}</b><span class="pos pos-${p.pos}">${POS_LABEL[p.pos]}</span><span class="muted">${esc(p.team)}</span>`
        : `<b>Player no longer in the game</b>`}</div>
      ${keys.sort((a, b) => order(a) - order(b)).map((key) => {
        const t = ovTarget(key), f = t.matches[0];
        const n = f && ovNumbers(t);
        const label = t.all ? `All ${db.data.horizon} GWs` : `GW${t.gw}${f ? ` · ${esc(f.opp)} (${f.home ? "H" : "A"})` : ""}`;
        return `<div class="ovr-item" data-ov="${key}">
          <div class="ovr-line"><b>${label}</b><span class="ovr-xp">${n ? n.xp : "No match to apply to"}</span>
            <button type="button" class="btn-link" data-remove aria-label="Remove ${esc(p?.name ?? "")} ${label}">Remove</button></div>
          ${n ? fieldInputs(t.player, f, key, overrides[key], n.model) : ""}
        </div>`;
      }).join("")}
    </section>`;
  }).join("");
}

// Refresh the numbers in place, so the box you've moved on to keeps its focus.
function refreshOvrPop() {
  for (const item of $$(".ovr-item", ovrList)) {
    const t = ovTarget(item.dataset.ov);
    if (!t.matches.length) continue;
    const n = ovNumbers(t);
    $(".ovr-xp", item).innerHTML = n.xp;
    for (const input of $$("input", item)) {
      const v = n.model[input.dataset.field];
      input.placeholder = v == null ? "" : EDIT_FIELDS[input.dataset.field].show(v);
    }
  }
}

function overridesChanged() {
  applyAllOverrides();
  renderPlayers();
  renderBudgetResults();
}

ovrList.addEventListener("change", (e) => {
  const { key, field } = e.target.dataset;
  if (!key) return;
  const F = EDIT_FIELDS[field], raw = e.target.value.trim();
  const next = { ...overrides[key] };
  if (raw === "" || isNaN(Number(raw))) delete next[field]; else next[field] = F.read(Number(raw));
  e.target.value = next[field] == null ? "" : F.show(next[field]);
  if (Object.keys(next).length) overrides[key] = next; else delete overrides[key];   // all boxes empty: back to the model
  overridesChanged();
  refreshOvrPop();
});
ovrList.addEventListener("click", (e) => {
  if (!e.target.closest("[data-remove]")) return;
  delete overrides[e.target.closest("[data-ov]").dataset.ov];
  overridesChanged();
  if (Object.keys(overrides).length) renderOvrPop(); else ovrPop.close();
});
$("#ovr-count").addEventListener("click", () => {
  closeEditor();
  renderOvrPop();
  ovrPop.showModal();
  ovrList.scrollTop = 0;
});
$("#ovr-close").addEventListener("click", () => ovrPop.close());
// Pressing the backdrop closes it; a drag that starts in a box and ends outside doesn't.
ovrPop.addEventListener("pointerdown", (e) => { if (e.target === ovrPop) ovrPop.close(); });

const table = document.getElementById("db-table");
table.addEventListener("mousemove", (e) => {
  const cell = e.target.closest("td.gw[data-pid]");
  if (cell) showTip(cell, e.clientX, e.clientY); else tip.hidden = true;
});
table.addEventListener("mouseleave", () => { tip.hidden = true; });
document.addEventListener("click", (e) => {
  if (e.composedPath().includes(editor)) return;
  const cell = e.target.closest("td.gw[data-pid]");
  const person = e.target.closest(".combo-p[data-player]");
  const nameCell = e.target.closest("#db-table td .pl[data-player]");
  if (cell) openEditor(db.byId.get(Number(cell.dataset.pid)), Number(cell.dataset.gw), "gw", cell.getBoundingClientRect());
  else if (nameCell) openEditor(db.byId.get(Number(nameCell.dataset.player)), null, "all", nameCell.getBoundingClientRect());
  else if (person) showPlayerTip(person, e.clientX, e.clientY);   // tap on touch screens
  else { tip.hidden = true; if (!editor.hidden) closeEditor(); }
});
addEventListener("scroll", (e) => { if (!editor.contains(e.target)) tip.hidden = true; }, true);

function statusDot(p) {
  if (p.status === "a") return "";
  const out = p.chance === 0 || (["i", "s", "u", "n"].includes(p.status) && p.chance == null);
  const title = out ? "Unavailable" : `${p.chance ?? "?"}% chance of playing`;
  return `<span class="status-dot ${out ? "x" : "d"}" title="${title}"></span>`;
}

async function api(path) {
  const res = await fetch(path);
  let body = null;
  try { body = await res.json(); } catch { /* non-JSON error page */ }
  if (!res.ok) {
    const detail = body && body.detail;
    throw new Error(typeof detail === "string" ? detail : `Request failed (${res.status}). Please try again.`);
  }
  return body;
}


// ---------- Player database ---------------------------------------------------------------

const db = { data: null, horizon: null, sort: { key: "xp", asc: false }, pos: new Set(), mine: new Set(), hiddenGws: new Set() };
const HORIZON = 5;   // the site always shows the next 5 gameweeks
const dbPrice = $("#db-price");
const dbPriceOut = $('output[data-for="db-price"]');

// Countdown to the next FPL deadline in the top bar.
let deadlineTimer = null;
function showDeadline(gw, iso) {
  const el = $("#deadline"), when = iso ? new Date(iso) : null;
  clearInterval(deadlineTimer);
  if (!when || isNaN(when)) { el.hidden = true; return; }
  $("#deadline-label").textContent = `GW${gw} deadline`;
  el.title = when.toLocaleString(undefined, { weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });
  const tick = () => {
    const mins = Math.floor((when - Date.now()) / 6e4);
    const d = Math.floor(mins / 1440), h = Math.floor(mins % 1440 / 60), m = mins % 60;
    $("#deadline-left").textContent = mins < 0 ? "passed" : d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
    el.classList.toggle("soon", mins >= 0 && mins < 24 * 60);
  };
  tick();
  deadlineTimer = setInterval(tick, 30e3);
  el.hidden = false;
}

async function loadPlayers() {
  const h = HORIZON;
  db.horizon = h;
  $("#db-caption").textContent = "Loading players…";
  $("#db-table").innerHTML = `<tbody><tr><td><div class="loading"><div class="ball"></div><p>Loading projections…</p></div></td></tr></tbody>`;
  try {
    const data = await api(`/api/players?horizon=${h}`);
    if (db.horizon !== h) return;  // a newer request superseded this one
    db.data = data;
    db.byId = new Map(data.players.map((x) => [x.id, x]));
    applyAllOverrides();
    renderBudgetResults();
    showDeadline(data.gw, data.deadline);
    const teams = [...new Set(data.players.map((x) => x.team))].sort();
    const sel = $("#db-team"), cur = sel.value;
    sel.innerHTML = `<option value="">All teams</option>` + teams.map((t) => `<option>${esc(t)}</option>`).join("");
    sel.value = cur;
    const maxPrice = Math.ceil(Math.max(...data.players.map((x) => x.price)) * 10) / 10;
    const atMax = Number(dbPrice.value) >= Number(dbPrice.max);
    dbPrice.max = maxPrice;
    if (atMax || Number(dbPrice.value) > maxPrice) dbPrice.value = maxPrice;
    renderPlayers();
  } catch (err) {
    if (db.horizon !== h) return;
    $("#db-caption").textContent = err.message;
    $("#db-table").innerHTML = "";
  }
}

// The database can leave gameweeks out: their columns go, and the totals count only the rest.
const shownGws = () => db.data.gws.map((g, i) => i).filter((i) => !db.hiddenGws.has(db.data.gws[i]));

function shownTotals(x, shown) {
  const xp = shown.reduce((sum, i) => sum + x.gw_xp[i], 0);
  return { xp, xp_gw: xp / shown.length, xppm: x.price > 0 ? xp / x.price : 0 };
}

function toggleGw(g) {
  if (db.hiddenGws.has(g)) db.hiddenGws.delete(g);
  else if (shownGws().length > 1) db.hiddenGws.add(g);   // one always stays
  if (db.sort.key.startsWith("gw:") && db.hiddenGws.has(db.data.gws[Number(db.sort.key.slice(3))])) {
    db.sort = { key: "xp", asc: false };
  }
  renderPlayers();
}

const EYE_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>`;

function filteredPlayers() {
  const terms = $("#db-search").value.split(",").map((t) => t.trim().toLowerCase()).filter(Boolean);
  const team = $("#db-team").value;
  const maxPrice = Number(dbPrice.value);
  const hideZero = $("#db-hide").checked;
  // "My team only" shows your whole squad, even injured or expensive players the
  // price and "projected 0" filters would hide.
  const mineOnly = db.mine.size > 0 && $("#myteam-only").checked;
  const shown = shownGws();
  const totals = new Map(db.data.players.map((x) => [x.id, shownTotals(x, shown)]));
  const rows = db.data.players.filter((x) =>
    (mineOnly ? db.mine.has(x.id) : x.price <= maxPrice && (!hideZero || totals.get(x.id).xp > 0)) &&
    (!db.pos.size || db.pos.has(x.pos)) &&
    (!team || x.team === team) &&
    (!terms.length || terms.some((t) => x.name.toLowerCase().includes(t))));
  const { key, asc } = db.sort;
  const value = (x) => key.startsWith("gw:") ? x.gw_xp[Number(key.slice(3))] : totals.get(x.id)[key] ?? x[key];
  return rows.sort((a, b) => {
    const va = value(a), vb = value(b);
    const cmp = typeof va === "string" ? va.localeCompare(vb) : va - vb;
    return asc ? cmp : -cmp;
  });
}

const BASE_COLS = [
  ["name", "Player"], ["price", "Price", true], ["form", "Form", true],
  ["ppg", "PPG", true], ["selected", "Sel %", true], ["xp", "Total xP", true],
  ["xp_gw", "xP/GW", true], ["xppm", "xPPM", true],
];

// ---------- Hero: headline stats and top projected players ----------

let heroCounted = false;
function countUp(el, to, decimals = 0) {
  if (heroCounted || matchMedia("(prefers-reduced-motion: reduce)").matches) { el.textContent = to.toFixed(decimals); return; }
  const t0 = performance.now(), dur = 900;
  const step = (t) => {
    const k = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - k, 3);
    el.textContent = (to * e).toFixed(decimals);
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

function renderHero() {
  const d = db.data;
  if (!d) return;
  const live = d.players.filter((x) => x.xp > 0);
  const byXp = [...live].sort((a, b) => b.xp - a.xp);
  const top = byXp[0];
  const best = live.reduce((m, x) => (!m || x.xp / x.price > m.xp / m.price ? x : m), null);
  $("#hero-eyebrow").innerHTML = `<i></i>Projections live for GW${d.gw}–GW${d.gw + d.horizon - 1}`;
  heroCounted = true;
  const maxXp = top ? top.xp : 1;
  $("#hero-picks").innerHTML = byXp.slice(0, 5).map((x, i) => `
    <button type="button" class="pick" data-pick="${x.id}" style="--d:${i * 70}ms">
      <span class="pick-rank">${i + 1}</span>
      ${face(x, "face-xl")}
      <span class="pick-name">${esc(x.name)}</span>
      <span class="pick-meta"><span class="pos pos-${x.pos}">${POS_LABEL[x.pos]}</span>${esc(x.team)}</span>
      <span class="pick-xp"><b>${f1(x.xp)}</b> xP <em>${money(x.price)}</em></span>
      <span class="pick-bar"><i style="width:${(100 * x.xp / maxXp).toFixed(1)}%"></i></span>
    </button>`).join("");
}

$("#hero-picks").addEventListener("click", (e) => {
  const el = e.target.closest("[data-pick]");
  const x = el && db.byId.get(Number(el.dataset.pick));
  if (!x) return;
  $("#db-search").value = x.name;
  renderPlayers();
  $("#db-card").scrollIntoView({ behavior: "smooth", block: "start" });
});

// Cards light up where the pointer is (at most once per frame).
let lightAt = null;
addEventListener("pointermove", (e) => {
  const queued = lightAt;
  lightAt = e;
  if (queued) return;
  requestAnimationFrame(() => {
    const { target, clientX, clientY } = lightAt;
    lightAt = null;
    const card = target.closest?.(".card, .stat, .picks");
    if (!card) return;
    const r = card.getBoundingClientRect();
    card.style.setProperty("--mx", `${clientX - r.left}px`);
    card.style.setProperty("--my", `${clientY - r.top}px`);
  });
}, { passive: true });

// The background stops drifting once you're a screen down, where the tables need the speed.
const restBackground = () => document.body.classList.toggle("bg-rest", scrollY > innerHeight);
addEventListener("scroll", restBackground, { passive: true });
restBackground();

function renderPlayers() {
  if (!db.data) return;
  renderHero();
  dbPriceOut.textContent = money(dbPrice.value);
  renderTransfers();   // follows any xP edits
  const rows = filteredPlayers();
  const d = db.data;
  const odds = d.odds[0] === d.odds[1] && d.odds[1] ? ` · bookmaker odds for all ${d.odds[1]} matches` : "";
  const shown = shownGws();
  const span = shown.length === d.gws.length
    ? `GW${d.gw}–GW${d.gw + d.horizon - 1}`
    : shown.map((i) => `GW${d.gws[i]}`).join(", ");
  $("#db-caption").textContent =
    `${rows.length} of ${d.players.length} players · projections for ${span}${odds}. Click a column to sort.`;
  $("#db-gws").innerHTML = d.gws.map((g) =>
    `<button type="button" data-gw="${g}" class="${db.hiddenGws.has(g) ? "" : "active"}" aria-pressed="${!db.hiddenGws.has(g)}">GW${g}</button>`).join("");
  const { key, asc } = db.sort;
  const eye = (g) => shown.length > 1
    ? `<button type="button" class="gw-eye" data-hide="${g}" title="Hide GW${g}" aria-label="Hide GW${g}">${EYE_ICON}</button>` : "";
  const cols = [...BASE_COLS, ...shown.map((i) => [`gw:${i}`, `GW${d.gws[i]}${eye(d.gws[i])}`, "gw"])];
  const fixturesIn = (x, g) => x.fixtures.filter((f) => f.gw === g);

  $("#db-table").innerHTML = `
    <thead><tr>${cols.map(([k, label, kind]) =>
      `<th data-key="${k}" class="${kind === "gw" ? "gw" : kind ? "num" : ""} ${k === key ? "sorted" + (asc ? " asc" : "") : ""}">${label}</th>`
    ).join("")}</tr></thead>
    <tbody>${rows.length ? rows.map((x) => ({ x, t: shownTotals(x, shown) })).map(({ x, t }) => `
      <tr class="${db.mine.has(x.id) ? "mine" : ""}">
        <td><div class="pl" data-player="${x.id}" title="Click to change his values for all ${d.horizon} gameweeks">${face(x)}<div>
          <div class="pl-name">${esc(x.name)}${statusDot(x)}${db.mine.has(x.id) ? `<span class="mine-badge">MINE</span>` : ""}${overrides[allKey(x.id)] ? `<span class="all-badge" title="You've changed his values for all gameweeks">EDITED</span>` : ""}</div>
          <div class="pl-team"><span class="pos pos-${x.pos}">${POS_LABEL[x.pos]}</span> ${esc(x.team)}</div></div></div></td>
        <td class="num">${money(x.price)}</td>
        <td class="num">${f1(x.form)}</td>
        <td class="num">${f1(x.ppg)}</td>
        <td class="num">${f1(x.selected)}%</td>
        <td class="num"><b>${f1(t.xp)}</b></td>
        <td class="num">${f1(t.xp_gw)}</td>
        <td class="num" title="Expected points per £1m over ${span}">${t.xppm.toFixed(2)}</td>
        ${shown.map((i) => gwCell(x.gw_xp[i], fixturesIn(x, d.gws[i]), x.id, d.gws[i])).join("")}
      </tr>`).join("")
      : `<tr><td colspan="${cols.length}" class="muted" style="text-align:center;padding:30px">No players match these filters.</td></tr>`}
    </tbody>`;
}

$("#db-gws").addEventListener("click", (e) => {
  const chip = e.target.closest("button[data-gw]");
  if (chip) toggleGw(Number(chip.dataset.gw));
});
$("#db-table").addEventListener("click", (e) => {
  const hide = e.target.closest("button[data-hide]");
  if (hide) { e.stopPropagation(); toggleGw(Number(hide.dataset.hide)); return; }   // not a sort
  const th = e.target.closest("th[data-key]");
  if (!th) return;
  const k = th.dataset.key;
  db.sort = db.sort.key === k ? { key: k, asc: !db.sort.asc } : { key: k, asc: k === "name" || k === "pos" };
  renderPlayers();
});
$$("#db-pos button").forEach((b) => b.addEventListener("click", () => {
  const pos = b.dataset.pos;
  db.pos.has(pos) ? db.pos.delete(pos) : db.pos.add(pos);
  b.classList.toggle("active", db.pos.has(pos));
  renderPlayers();
}));
let searchTimer;
$("#db-search").addEventListener("input", () => { clearTimeout(searchTimer); searchTimer = setTimeout(renderPlayers, 120); });
["#db-team", "#db-hide"].forEach((s) => $(s).addEventListener("change", renderPlayers));
// Rebuilding the table takes tens of milliseconds, too slow to do on every £0.1m step of a
// drag. The price label follows the thumb at once; the table catches up when the drag
// pauses, and straight away when it's released.
let priceTimer;
dbPrice.addEventListener("input", () => {
  dbPriceOut.textContent = money(dbPrice.value);
  clearTimeout(priceTimer);
  priceTimer = setTimeout(renderPlayers, 140);
});
dbPrice.addEventListener("change", () => { clearTimeout(priceTimer); renderPlayers(); });

// ---------- Transfers: each owned player vs the best replacement he can fund ----------------
// Replacements are same position, not already owned, cost no more than his selling price plus
// the bank, and keep the squad to 3 players per club. "Worth it" is xP alone: any gain is worth
// a free transfer, and a gain of 4+ pays for a -4 hit.

const HIT = 4;
const signed = (v) => (Math.abs(v) < 0.05 ? "0.0" : (v > 0 ? "+" : "") + f1(v));  // never "-0.0"

async function loadTransfers(id) {
  const card = $("#transfers-card");
  card.hidden = false;
  $("#tr-status").textContent = "Working out your selling prices…";
  $("#tr-chart").innerHTML = "";
  try {
    db.money = await api(`/api/team/${id}/money`);
    renderTransfers();
  } catch (err) {
    db.money = null;
    $("#tr-status").textContent = `Couldn't load your bank and selling prices: ${err.message}`;
  }
}

function bestReplacements(p, cash, clubCount) {
  const budget = (cash.selling[p.id] ?? p.price) + cash.bank;
  return db.data.players
    .filter((c) => c.pos === p.pos && !db.mine.has(c.id) && c.price <= budget + 1e-9 && c.xp > 0 &&
      (clubCount[c.team] ?? 0) - (c.team === p.team ? 1 : 0) < 3)
    .sort((a, b) => b.xp - a.xp)
    .slice(0, 3);
}

function renderTransfers() {
  const cash = db.money;
  if (!cash || !db.data || !db.mine.size) return;
  const d = db.data;
  const mine = d.players.filter((x) => db.mine.has(x.id));
  const clubCount = {};
  mine.forEach((x) => { clubCount[x.team] = (clubCount[x.team] ?? 0) + 1; });

  const rows = mine.map((p) => {
    const alts = bestReplacements(p, cash, clubCount);
    const best = alts[0];
    return { p, alts, best, gain: best ? best.xp - p.xp : 0 };
  }).sort((a, b) => b.gain - a.gain);

  // Scale to the second-biggest swing so one outlier (a benched keeper, say) doesn't squash
  // every other bar; anything beyond runs to the edge with an arrow.
  const swings = rows.map((r) => Math.abs(r.gain)).sort((a, b) => b - a);
  const span = Math.max(HIT + 2, (swings[1] ?? swings[0] ?? 0) * 1.15);
  const clamp = (v) => Math.max(-span, Math.min(span, v));
  const pct = (v) => (50 + 50 * clamp(v) / span).toFixed(2);   // zero sits in the middle
  const ft = cash.free_transfers;
  $("#tr-status").innerHTML = `<b>${ft}</b> free transfer${ft === 1 ? "" : "s"} · <b>${money(cash.bank)}</b> in the bank · GW${d.gw}–GW${d.gw + d.horizon - 1}`;
  const verdict = (g) => g >= HIT ? ["hit", `Worth a −${HIT}`] : g > 0.5 ? ["free", "Use a free transfer"] : ["keep", "Keep"];

  $("#tr-chart").innerHTML = `
    <div class="tr-row tr-head" role="row">
      <span role="columnheader">Your player</span><span role="columnheader">Best replacement</span>
      <span role="columnheader" class="tr-axis-head">xP gained over ${d.horizon} GWs</span><span role="columnheader">Verdict</span>
    </div>` + rows.map((r, i) => {
    const [cls, label] = verdict(r.gain);
    const lo = Math.min(0, r.gain), hi = Math.max(0, r.gain);
    return `
    <div class="tr-row tr-${cls}${Math.abs(r.gain) > span ? (r.gain > 0 ? " tr-over" : " tr-under") : ""}" role="row" data-i="${i}">
      <span class="tr-out" role="cell">${face(r.p, "face-sm")}<span><b>${esc(r.p.name)}</b>
        <small><span class="pos pos-${r.p.pos}">${POS_LABEL[r.p.pos]}</span> ${esc(r.p.team)} · ${f1(r.p.xp)} xP · <span title="What you'd get for selling him">${money(cash.selling[r.p.id] ?? r.p.price)}</span></small></span></span>
      <span class="tr-in" role="cell">${r.best ? `${face(r.best, "face-sm")}<span><b>${esc(r.best.name)}</b>
        <small>${esc(r.best.team)} · ${f1(r.best.xp)} xP · ${money(r.best.price)}</small></span>` : `<small class="muted">No one better you can afford</small>`}</span>
      <span class="tr-bar" role="cell">
        <span class="tr-track"><i class="tr-zero"></i><i class="tr-hitline" style="left:${pct(HIT)}%"></i>
          <i class="tr-fill" style="left:${pct(lo)}%;width:${(pct(hi) - pct(lo)).toFixed(2)}%"></i></span>
        <b class="tr-gain">${signed(r.gain)}</b>
      </span>
      <span class="tr-verdict" role="cell"><span class="tr-tag">${label}</span></span>
    </div>`;
  }).join("");
  trRows = rows;
}

// Hover a row: the next 5 gameweeks side by side, and the runners-up.
let trRows = [];
const trTip = $("#tr-tip");
document.body.append(trTip);   // outside the card, so nothing in it can clip the box
$("#tr-chart").addEventListener("pointermove", (e) => {
  const row = e.target.closest(".tr-row[data-i]");
  if (!row) { trTip.hidden = true; return; }
  const r = trRows[Number(row.dataset.i)];
  if (!r?.best) { trTip.hidden = true; return; }
  const d = db.data;
  trTip.innerHTML = `
    <div class="tip-head"><b>${esc(r.p.name)} → ${esc(r.best.name)}</b></div>
    <table class="tr-tip-table"><tr><th></th>${d.gws.map((g) => `<th>GW${g}</th>`).join("")}<th>Total</th></tr>
      <tr><td>${esc(r.p.name)}</td>${r.p.gw_xp.map((v) => `<td>${f1(v)}</td>`).join("")}<td>${f1(r.p.xp)}</td></tr>
      <tr><td>${esc(r.best.name)}</td>${r.best.gw_xp.map((v) => `<td>${f1(v)}</td>`).join("")}<td>${f1(r.best.xp)}</td></tr>
      <tr class="tr-tip-diff"><td>Difference</td>${r.best.gw_xp.map((v, i) => `<td>${signed(v - r.p.gw_xp[i])}</td>`).join("")}<td>${signed(r.gain)}</td></tr>
    </table>
    ${r.alts.length > 1 ? `<p class="tr-tip-alts">Also: ${r.alts.slice(1).map((a) => `${esc(a.name)} (${money(a.price)}, ${signed(a.xp - r.p.xp)})`).join(", ")}</p>` : ""}`;
  trTip.hidden = false;
  const pad = 14, w = trTip.offsetWidth, h = trTip.offsetHeight;
  trTip.style.left = `${Math.min(e.clientX + pad, innerWidth - w - 8)}px`;
  trTip.style.top = `${e.clientY + pad + h > innerHeight ? e.clientY - h - pad : e.clientY + pad}px`;
});
$("#tr-chart").addEventListener("pointerleave", () => { trTip.hidden = true; });

// ---------- My team ---------------------------------------------------------------------

const myTeamInput = $("#myteam-id");
const myStatus = $("#myteam-status");

function setMyStatus(text, cls = "") {
  myStatus.textContent = text;
  myStatus.className = "myteam-status " + cls;
}

async function loadMyTeam(id) {
  const btn = $("#myteam-load");
  btn.disabled = true;
  setMyStatus("Loading your squad…");
  try {
    const team = await api(`/api/team/${id}`);
    db.mine = new Set(team.players);
    $("#budget-exclude-wrap").hidden = false;
    renderBudgetResults();
    store.set("myteam-id", id);
    setMyStatus(`${team.name} · your ${team.players.length} players are highlighted`, "ok");
    $("#myteam-only-wrap").hidden = false;
    $("#myteam-clear").hidden = false;
    renderPlayers();
    loadTransfers(id);
  } catch (err) {
    setMyStatus(err.message, "err");
  } finally {
    btn.disabled = false;
  }
}

$("#myteam-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const id = myTeamInput.value.trim();
  if (!/^\d+$/.test(id)) { setMyStatus("Enter your team ID as a number, e.g. 123456.", "err"); return; }
  loadMyTeam(id);
});
$("#myteam-only").addEventListener("change", (e) => {
  store.set("myteam-only", e.target.checked);
  renderPlayers();
});
$("#ovr-reset").addEventListener("click", () => {
  overrides = {};
  overridesChanged();
});
$("#myteam-clear").addEventListener("click", () => {
  db.mine = new Set();
  db.money = null;
  $("#transfers-card").hidden = true;
  $("#budget-exclude-wrap").hidden = true;
  renderBudgetResults();
  store.set("myteam-id", null);
  myTeamInput.value = "";
  $("#myteam-only").checked = false;
  $("#myteam-only-wrap").hidden = true;
  $("#myteam-clear").hidden = true;
  setMyStatus("");
  renderPlayers();
});

// Remember the team between visits and load it straight away; ?team=123456 also works.
const linkedTeam = new URLSearchParams(location.search).get("team");
const savedTeam = linkedTeam && /^\d+$/.test(linkedTeam) ? linkedTeam : store.get("myteam-id", null);
$("#myteam-only").checked = store.get("myteam-only", false);
if (savedTeam) {
  myTeamInput.value = savedTeam;
  loadMyTeam(savedTeam);
}

// ---------- Budget search --------------------------------------------------------------
// Best combinations of N players (by position) whose prices add up to at most the budget,
// ranked by total xP. Exact: a depth-first search over each position's players sorted by
// xP, pruned when the rest can't fit the budget or can't beat the current top results.

const BUDGET_TOP = 25;
const budgetSlots = { GKP: 0, DEF: 1, MID: 1, FWD: 0 };
let lastBudget = null;   // {budget, slots, exclude}: re-run when projections change

function bestCombos(players, slots, budget, top = BUDGET_TOP) {
  const order = ["GKP", "DEF", "MID", "FWD"].flatMap((pos) => Array(slots[pos]).fill(pos));
  const cands = {};
  for (const pos of new Set(order)) {
    cands[pos] = players.filter((x) => x.pos === pos && x.xp > 0 && x.price <= budget + 1e-9)
      .sort((a, b) => b.xp - a.xp);
  }
  // Upper bound on xP and lower bound on cost for slots i.. (same-position slots take the
  // next-best / next-cheapest players).
  const used = {};
  const bestXp = [], cheapest = [];
  for (const pos of order) {
    const k = used[pos] = (used[pos] || 0) + 1;
    bestXp.push(cands[pos][k - 1]?.xp ?? -Infinity);
    cheapest.push([...cands[pos]].sort((a, b) => a.price - b.price)[k - 1]?.price ?? Infinity);
  }
  const n = order.length;
  const xpAfter = Array(n + 1).fill(0), costAfter = Array(n + 1).fill(0);
  for (let i = n - 1; i >= 0; i--) {
    xpAfter[i] = xpAfter[i + 1] + bestXp[i];
    costAfter[i] = costAfter[i + 1] + cheapest[i];
  }

  const results = [];   // sorted by xp desc, at most `top`
  const pick = [];
  const floor = () => (results.length < top ? -Infinity : results[results.length - 1].xp);
  (function dfs(i, start, left, xp) {
    if (i === n) {
      const r = { players: [...pick], xp, cost: budget - left };
      let at = results.findIndex((x) => x.xp < xp);
      if (at === -1) at = results.length;
      results.splice(at, 0, r);
      if (results.length > top) results.pop();
      return;
    }
    const list = cands[order[i]];
    for (let j = start; j < list.length; j++) {
      const p = list[j];
      if (xp + p.xp + xpAfter[i + 1] <= floor()) break;        // sorted by xP: nothing better follows
      if (p.price + costAfter[i + 1] > left + 1e-9) continue;   // can't afford the rest with him
      pick.push(p);
      const sameNext = order[i + 1] === order[i];
      dfs(i + 1, sameNext ? j + 1 : 0, left - p.price, xp + p.xp);
      pick.pop();
    }
  })(0, 0, budget, 0);
  return results;
}

function renderBudgetResults() {
  if (!lastBudget || !db.data) return;
  const { budget, slots, exclude } = lastBudget;
  const pool = exclude && db.mine.size ? db.data.players.filter((x) => !db.mine.has(x.id)) : db.data.players;
  const t0 = performance.now();
  const combos = bestCombos(pool, slots, budget);
  const ms = Math.round(performance.now() - t0);
  const wanted = Object.entries(slots).filter(([, n]) => n).map(([pos, n]) => `${n} ${POS_LABEL[pos]}`).join(" + ");
  const status = $("#budget-status");
  status.className = "budget-status";
  if (!combos.length) {
    status.textContent = `No ${wanted} combination fits ${money(budget)}.`;
    status.classList.add("err");
    $("#budget-results-wrap").hidden = true;
    return;
  }
  status.textContent = `Top ${combos.length} ${wanted} combinations for ${money(budget)}` +
    `${exclude && db.mine.size ? ", skipping your players" : ""} (searched in ${ms} ms).`;
  const h = db.data.horizon;
  $("#budget-results").innerHTML = `
    <thead><tr><th>#</th><th>Players</th><th class="num">Cost</th><th class="num">Left</th>
      <th class="num">Total xP</th><th class="num">xP/GW</th><th></th></tr></thead>
    <tbody>${combos.map((c, i) => `
      <tr>
        <td>${i + 1}</td>
        <td><div class="combo">${c.players.map((p) => `
          <span class="combo-p" data-player="${p.id}">${face(p, "face-sm")}<b>${esc(p.name)}</b>
            <span class="pos pos-${p.pos}">${POS_LABEL[p.pos]}</span>
            <small>${esc(p.team)} · ${money(p.price)} · ${f1(p.xp)}</small></span>`).join("")}</div></td>
        <td class="num">${money(c.cost)}</td>
        <td class="num">${money(budget - c.cost)}</td>
        <td class="num"><b>${f1(c.xp)}</b></td>
        <td class="num">${f1(c.xp / h)}</td>
        <td><button type="button" class="btn-link" data-compare="${c.players.map((p) => p.id).join(",")}">Compare</button></td>
      </tr>`).join("")}</tbody>`;
  $("#budget-results-wrap").hidden = false;
}

$$("#budget-slots .stepper").forEach((el) => {
  const pos = el.dataset.pos, out = el.querySelector("output");
  const show = () => { out.textContent = budgetSlots[pos]; el.classList.toggle("on", budgetSlots[pos] > 0); };
  el.addEventListener("click", (e) => {
    const d = Number(e.target.dataset.d || 0);
    if (!d) return;
    budgetSlots[pos] = Math.max(0, Math.min(pos === "GKP" ? 2 : 3, budgetSlots[pos] + d));
    show();
  });
  show();
});

$("#budget-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const budget = Number($("#budget-amount").value);
  const status = $("#budget-status");
  if (!(budget > 0)) { status.textContent = "Enter your budget in £m, e.g. 11.3."; status.className = "budget-status err"; return; }
  if (!Object.values(budgetSlots).some(Boolean)) { status.textContent = "Pick at least one player to buy."; status.className = "budget-status err"; return; }
  if (Object.values(budgetSlots).reduce((a, b) => a + b, 0) > 4) { status.textContent = "Pick up to 4 players at once."; status.className = "budget-status err"; return; }
  if (!db.data) { status.textContent = "Still loading players, try again in a moment."; status.className = "budget-status err"; return; }
  lastBudget = { budget, slots: { ...budgetSlots }, exclude: $("#budget-exclude").checked };
  renderBudgetResults();
});
$("#budget-exclude").addEventListener("change", (e) => {
  if (lastBudget) { lastBudget.exclude = e.target.checked; renderBudgetResults(); }
});

// "Compare" puts a combination's players in the database search so their fixtures and
// gameweek xP sit side by side.
$("#budget-results").addEventListener("mousemove", (e) => {
  const el = e.target.closest(".combo-p[data-player]");
  if (el) showPlayerTip(el, e.clientX, e.clientY); else tip.hidden = true;
});
$("#budget-results").addEventListener("mouseleave", () => { tip.hidden = true; });
$("#budget-results").addEventListener("click", (e) => {
  const ids = e.target.dataset?.compare;
  if (!ids) return;
  const names = ids.split(",").map((id) => db.byId.get(Number(id))?.name).filter(Boolean);
  $("#db-search").value = names.join(", ");
  renderPlayers();
  $("#db-table").closest(".card").scrollIntoView({ behavior: "smooth", block: "start" });
});

loadPlayers();
