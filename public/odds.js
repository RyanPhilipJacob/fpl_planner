"use strict";

// Team odds tab: every team's clean-sheet chance and expected goals for the next 5
// gameweeks (from odds.csv via /api/teams), with an animated mascot per club.
// Uses $, $$, esc and store from app.js. The badges are the official ones, shown as they
// are; the mascots are our own drawings that animate next to them.

const BADGE_URL = (code) => `https://resources.premierleague.com/premierleague/badges/t${code}.svg`;

// ---------- Mascots (64 x 64 drawings; parts with classes are animated in style.css) ----------

// A big cat's head for the roaring clubs; stripes for the tiger.
const roarHead = (mane, face, roar, stripes = "") => `
  <g class="head">
    <circle cx="30" cy="32" r="18" fill="${mane}"/>
    <circle cx="30" cy="32" r="21" fill="none" stroke="${mane}" stroke-width="6" stroke-dasharray="4 3"/>
    <circle cx="20" cy="21" r="4.5" fill="${face}"/><circle cx="40" cy="21" r="4.5" fill="${face}"/>
    <circle cx="30" cy="33" r="12.5" fill="${face}"/>
    ${stripes}
    <circle cx="25.5" cy="29.5" r="1.7" fill="#161616"/><circle cx="34.5" cy="29.5" r="1.7" fill="#161616"/>
    <path d="M27.4 34.5h5.2L30 37.6z" fill="#3a2318"/>
    <ellipse class="mouth" cx="30" cy="41" rx="4.2" ry="2.8" fill="#5c0f14"/>
  </g>
  <g class="roar" fill="none" stroke="${roar}" stroke-width="2.6" stroke-linecap="round">
    <path d="M52 26q5 6 0 12"/><path d="M56.5 21.5q8 10.5 0 21"/>
  </g>`;

const TIGER_STRIPES = `<g stroke="#1a1208" stroke-width="1.6" stroke-linecap="round" fill="none">
  <path d="M30 21v4"/><path d="M26 22l1.5 3.4"/><path d="M34 22l-1.5 3.4"/>
  <path d="M18.5 31l4 1"/><path d="M19 35.5l3.6-.4"/><path d="M41.5 31l-4 1"/><path d="M41 35.5l-3.6-.4"/></g>`;

const MASCOTS = {
  // Arsenal: the cannon fires.
  ARS: `
    <g class="smoke" fill="#e8e8e8"><circle cx="47" cy="23" r="5"/><circle cx="52" cy="20" r="3.5"/></g>
    <circle class="ball" cx="47" cy="23" r="3.6" fill="#1b1b1b" stroke="#555" stroke-width=".8"/>
    <g transform="rotate(-18 22 34)"><g class="barrel">
      <rect x="12" y="27" width="32" height="11" rx="4.5" fill="#c9973f" stroke="#7a5418" stroke-width="1.2"/>
      <rect x="40" y="25.5" width="5" height="14" rx="2" fill="#a77a2c"/>
      <circle cx="12" cy="32.5" r="3" fill="#a77a2c"/>
    </g></g>
    <circle cx="22" cy="44" r="9" fill="#5b3a1e" stroke="#2e1c0c" stroke-width="1.5"/>
    <g stroke="#2e1c0c" stroke-width="1.5"><path d="M22 35v18M13 44h18M15.6 37.6l12.8 12.8M28.4 37.6L15.6 50.4"/></g>
    <circle cx="22" cy="44" r="2.4" fill="#c9973f"/>`,

  // Liverpool: the Liver bird flaps its wings.
  LIV: `
    <path class="wing wing-b" d="M34 30C42 19 51 16 58 18c-5 5-11 11-21 17z" fill="#9d0c22"/>
    <path d="M29 53h3l-.6-8c7-2 10-9 7-15-2-4-1.5-8 2-10l5.5-1-5-2.5c-6-1.5-10.5 2.5-10.5 8.5-6 2.5-8 11-4 18z" fill="#C8102E"/>
    <circle cx="40.5" cy="18.2" r="1.2" fill="#fff"/>
    <path d="M46 17.5q5 3 3 8" fill="none" stroke="#2bd47d" stroke-width="2" stroke-linecap="round"/>
    <path d="M27 53l-3 4M32 53l3 4" stroke="#C8102E" stroke-width="2" stroke-linecap="round"/>
    <path class="wing wing-f" d="M31 30C21 22 12 21 6 25c6 2 12 6 23 12z" fill="#e2213f"/>`,

  // Man City: the ship sails off.
  MCI: `
    <g class="ship">
      <path d="M32 13v26" stroke="#7a5418" stroke-width="2"/>
      <path d="M33.5 15v21l15-2.5z" fill="#ffffff"/>
      <path d="M30.5 17v19l-13-2.5z" fill="#6CABDD"/>
      <path d="M32 13l7 2.5-7 2.5z" fill="#d4a24c"/>
      <path d="M10 39h44l-7 9H17z" fill="#d4a24c" stroke="#7a5418" stroke-width="1.2"/>
      <circle cx="24" cy="43" r="1.3" fill="#7a5418"/><circle cx="32" cy="43" r="1.3" fill="#7a5418"/><circle cx="40" cy="43" r="1.3" fill="#7a5418"/>
    </g>
    <path class="waves" d="M-16 52q4-3.5 8 0t8 0 8 0 8 0 8 0 8 0 8 0 8 0 8 0 8 0 8 0" fill="none" stroke="#6CABDD" stroke-width="2.4" stroke-linecap="round"/>`,

  // Man Utd: the devil's trident jabs.
  MUN: `
    <g transform="rotate(38 32 34)"><g class="jab" fill="#DA291C" stroke="#7d0f08" stroke-width="1">
      <rect x="30" y="24" width="4" height="36" rx="1.5"/>
      <path d="M21 13l3 2v9h6V11l2-5 2 5v13h6v-9l3-2v14c0 2-1 3-3 3H24c-2 0-3-1-3-3z"/>
      <path d="M21 13l1.5-5 1.5 7zM43 13l-1.5-5-1.5 7z"/>
    </g></g>`,

  // Chelsea: the lion roars.
  CHE: roarHead("#c8902c", "#f1c25a", "#4d8ff0"),

  // Spurs: a basketball turns into a football and the cockerel kicks it.
  TOT: `
    <path d="M14 22c-6 2-9 8-7 13 3-3 6-4 9-4" fill="#132257"/>
    <path d="M12 20c-4-1-8 1-9 5 3-1 6-1 9 1" fill="#2a3a7a"/>
    <ellipse cx="27" cy="31" rx="13" ry="10" fill="#e9ecf5"/>
    <path d="M33 22c0-6 4-10 8-9 3 1 4 4 3 7l5 2-5 1c-1 4-5 6-9 6z" fill="#e9ecf5"/>
    <path d="M38 13.5l1.5-3 1.5 2.5 1.8-2.5 1 3.5" fill="#d62e3a"/>
    <circle cx="42" cy="17" r="1.1" fill="#132257"/>
    <path d="M24 40l-1 10h-3M24 50h4" fill="none" stroke="#132257" stroke-width="2" stroke-linecap="round"/>
    <g class="kick-leg"><path d="M31 39l3 8 4 1" fill="none" stroke="#132257" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></g>
    <g class="tot-ball">
      <g class="bball"><circle cx="45" cy="48" r="5.5" fill="#f28a1e"/>
        <path d="M39.5 48h11M45 42.5v11M41 44q4 4 0 8M49 44q-4 4 0 8" fill="none" stroke="#6b3200" stroke-width=".9"/></g>
      <g class="fball"><circle cx="45" cy="48" r="5.5" fill="#fff" stroke="#222" stroke-width=".8"/>
        <path d="M45 45.4l2.4 1.8-.9 2.8h-3l-.9-2.8z" fill="#222"/></g>
    </g>`,

  // Brighton: a seagull glides past.
  BHA: `
    <g class="gull">
      <path d="M6 30q9-10 19-1 3-2 6-1 3-2 6 1 10-9 19 1" fill="none" stroke="#ffffff" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
      <ellipse cx="31" cy="30.5" rx="5" ry="2.6" fill="#ffffff"/>
      <path d="M35.5 30l3.5.8-3.5.8z" fill="#f5b400"/>
      <path d="M26 31l-3 1.5" stroke="#0057B8" stroke-width="2" stroke-linecap="round"/>
    </g>
    <path d="M8 48q6-3 12 0t12 0 12 0 12 0" fill="none" stroke="#0057B8" stroke-width="2" stroke-linecap="round" opacity=".7"/>`,

  // Hull: the tiger roars.
  HUL: roarHead("#e08a14", "#f5a12d", "#ffd27a", TIGER_STRIPES),

  // Aston Villa: the lion swipes its claw.
  AVL: `
    <g class="slashes" fill="none" stroke="#95BFE5" stroke-width="2.6" stroke-linecap="round">
      <path d="M45 10l12 22"/><path d="M40 12l12 22"/><path d="M35 14l12 22"/></g>
    <g class="paw">
      <path d="M13 58c-3-9 0-18 9-22" fill="none" stroke="#670E36" stroke-width="10" stroke-linecap="round"/>
      <g fill="#f3e7d0"><path d="M20 20l1.5-6 2.5 6z"/><path d="M27.5 16.5l2-6 2 6z"/><path d="M35 18l3-5.5 1 6.5z"/><path d="M40.5 25l4.5-4 0 6z"/></g>
      <circle cx="28" cy="35" r="10.5" fill="#670E36"/>
      <circle cx="22" cy="24" r="4.4" fill="#670E36"/><circle cx="29.5" cy="21" r="4.4" fill="#670E36"/>
      <circle cx="36.5" cy="23.5" r="4.2" fill="#670E36"/><circle cx="40" cy="30.5" r="3.8" fill="#670E36"/>
      <ellipse cx="29" cy="37" rx="5.5" ry="4.5" fill="#95BFE5"/>
      <g fill="#95BFE5"><circle cx="22.5" cy="25" r="1.8"/><circle cx="29.5" cy="22" r="1.8"/><circle cx="36" cy="24.5" r="1.7"/><circle cx="39.2" cy="31" r="1.5"/></g>
    </g>`,

  // Bournemouth: the player heads the ball away.
  BOU: `
    <g class="header-body">
      <path d="M18 31l-7 7M30 31l7 7" stroke="#DA291C" stroke-width="3.4" stroke-linecap="round"/>
      <path d="M17 29c2-2 12-2 14 0l3 13-5 1-1 12h-4l-1-10-2 10h-4l1-13-5-1z" fill="#DA291C" stroke="#ffb3ad" stroke-width=".8"/>
      <path d="M18.5 32h10M18 36h11" stroke="#1b1b1b" stroke-width="2"/>
      <circle cx="24" cy="20" r="6.5" fill="#2a2a2a" stroke="#ffb3ad" stroke-width="1"/>
    </g>
    <g class="bou-ball"><circle cx="34" cy="12" r="4.2" fill="#fff" stroke="#222" stroke-width=".8"/>
      <path d="M34 10l1.9 1.4-.7 2.2h-2.4l-.7-2.2z" fill="#222"/></g>`,

  // Brentford: a bee buzzes around.
  BRE: `
    <g class="bee">
      <ellipse class="bee-wing" cx="28" cy="25" rx="5" ry="7" fill="#e8f6ff" opacity=".85"/>
      <ellipse class="bee-wing bee-wing-2" cx="35" cy="25" rx="5" ry="7" fill="#e8f6ff" opacity=".7"/>
      <ellipse cx="32" cy="34" rx="11" ry="7.5" fill="#ffc400"/>
      <path d="M27 27.5v13M32 26.5v15M37 27.5v13" stroke="#1b1b1b" stroke-width="2.6"/>
      <circle cx="43.5" cy="33" r="4.2" fill="#1b1b1b"/>
      <path d="M20.5 34l-3 1" stroke="#1b1b1b" stroke-width="2" stroke-linecap="round"/>
      <path d="M45 29.5q2-5 5-5M43 29q0-5 2-7" fill="none" stroke="#1b1b1b" stroke-width="1.2"/>
      <circle cx="44.5" cy="32.5" r="1" fill="#fff"/>
    </g>`,

  // Coventry: the elephant raises its trunk and trumpets.
  COV: `
    <g class="notes" fill="#ffffff" font-size="10" font-weight="700" font-family="sans-serif">
      <text x="50" y="18">♪</text><text x="56" y="10">♫</text></g>
    <ellipse cx="26" cy="36" rx="16" ry="11" fill="#59CBE8"/>
    <rect x="14" y="42" width="5" height="11" rx="2" fill="#4bb3d0"/><rect x="31" y="42" width="5" height="11" rx="2" fill="#4bb3d0"/>
    <circle cx="41" cy="29" r="9" fill="#59CBE8"/>
    <path d="M37 22c-6-2-9 3-8 8 1 3 4 4 7 3z" fill="#3fa6c4"/>
    <circle cx="43.5" cy="27" r="1.3" fill="#0d2a33"/>
    <path class="trunk" d="M47 31c3 3 4 8 3 13-.5 2 1.5 3 3 1.5" fill="none" stroke="#59CBE8" stroke-width="4.5" stroke-linecap="round"/>
    <path d="M45 33l4 3" stroke="#fff" stroke-width="1.6" stroke-linecap="round"/>`,

  // Crystal Palace: the eagle spreads its wings and lifts off.
  CRY: `
    <g class="eagle">
      <path class="wing wing-l" d="M28 30C20 22 10 20 4 24c5 1 8 4 10 7-3 0-5 1-7 3 7 0 14 1 21 1z" fill="#1B458F"/>
      <path class="wing wing-r" d="M36 30c8-8 18-10 24-6-5 1-8 4-10 7 3 0 5 1 7 3-7 0-14 1-21 1z" fill="#1B458F"/>
      <ellipse cx="32" cy="35" rx="6" ry="10" fill="#C4122E"/>
      <circle cx="32" cy="23" r="5" fill="#ffffff"/>
      <path d="M33.5 23.5l4 1.5-4 1.5z" fill="#f5b400"/>
      <circle cx="33" cy="22" r="1" fill="#111"/>
      <path d="M28 45l4 5 4-5z" fill="#1B458F"/>
    </g>`,

  // Everton: the tower's windows light up and a toffee pops out.
  EVE: `
    <g class="toffee"><path d="M26 10l-4-3v8zM38 10l4-3v8z" fill="#ffd54a"/>
      <ellipse cx="32" cy="10.5" rx="6" ry="4" fill="#ffd54a" stroke="#b8860b" stroke-width=".8"/></g>
    <path d="M22 54V30h20v24z" fill="#003399" stroke="#ffffff" stroke-width="1.2"/>
    <path d="M21 30v-4h3v2h3v-2h3v2h4v-2h3v2h3v-2h3v4z" fill="#003399" stroke="#ffffff" stroke-width="1.2"/>
    <path d="M25 26c0-6 3-9 7-10 4 1 7 4 7 10z" fill="#003399" stroke="#ffffff" stroke-width="1.2"/>
    <rect class="win win-1" x="29" y="33" width="6" height="6" rx="3" fill="#0b1a4d"/>
    <rect class="win win-2" x="25" y="43" width="5" height="7" rx="2.5" fill="#0b1a4d"/>
    <rect class="win win-3" x="34" y="43" width="5" height="7" rx="2.5" fill="#0b1a4d"/>`,

  // Fulham: smoke puffs from the cottage chimney.
  FUL: `
    <g class="puffs" fill="#d9dde6"><circle class="puff p1" cx="42" cy="17" r="3.5"/>
      <circle class="puff p2" cx="42" cy="17" r="3.5"/><circle class="puff p3" cx="42" cy="17" r="3.5"/></g>
    <rect x="39" y="19" width="6" height="11" fill="#7a2b20"/>
    <path d="M12 34L32 18l20 16z" fill="#1b1b1b" stroke="#fff" stroke-width="1"/>
    <rect x="16" y="33" width="32" height="20" fill="#ffffff"/>
    <rect x="29" y="41" width="7" height="12" fill="#1b1b1b"/>
    <rect x="19" y="38" width="7" height="6" fill="#ffd54a"/><rect x="39" y="38" width="7" height="6" fill="#ffd54a"/>`,

  // Ipswich: the Suffolk Punch horse rears up.
  IPS: `
    <g class="horse">
      <path d="M18 34c0-6 6-9 14-9h8l6-8c3-3 7-2 8 1l2 5-4 1-3-2-4 8c-1 4-3 7-7 8H24c-4 0-6-1-6-4z" fill="#0044A9"/>
      <path d="M48 16l1-4 2 4" fill="#0044A9"/>
      <circle cx="51" cy="19" r=".9" fill="#fff"/>
      <path d="M44 18c-3 1-5 4-6 7" fill="none" stroke="#002a6b" stroke-width="2"/>
      <path d="M18 33c-4 1-6 5-6 9 2-2 4-3 6-3" fill="#002a6b"/>
      <path d="M22 39l-2 14M28 40l1 13" stroke="#0044A9" stroke-width="3.4" stroke-linecap="round"/>
      <g class="front-legs"><path d="M38 40l1 13M43 39l3 13" stroke="#0044A9" stroke-width="3.4" stroke-linecap="round"/></g>
    </g>`,

  // Leeds: the white rose spins and blooms.
  LEE: `
    <path d="M32 44v14" stroke="#2f8a3a" stroke-width="2.5"/>
    <path d="M32 52c-6-1-9-5-9-8 5 0 8 3 9 8zM32 50c5-1 8-4 8-7-4 0-7 3-8 7z" fill="#2f8a3a"/>
    <g class="rose">
      <g class="petals" fill="#ffffff" stroke="#cfd6e4" stroke-width=".8">
        <circle cx="32" cy="20" r="8"/><circle cx="43.4" cy="28.3" r="8"/><circle cx="39" cy="41.7" r="8"/>
        <circle cx="25" cy="41.7" r="8"/><circle cx="20.6" cy="28.3" r="8"/>
      </g>
      <circle cx="32" cy="32" r="6.5" fill="#ffd54a" stroke="#d9a400" stroke-width="1"/>
      <g fill="#1D428A"><circle cx="32" cy="29" r="1"/><circle cx="35" cy="32" r="1"/><circle cx="32" cy="35" r="1"/><circle cx="29" cy="32" r="1"/></g>
    </g>`,

  // Newcastle: a magpie hops and pecks.
  NEW: `
    <g class="magpie">
      <path d="M14 30l-10 6 12-2z" fill="#1b1b1b" stroke="#888" stroke-width=".6"/>
      <ellipse cx="28" cy="34" rx="13" ry="9" fill="#1b1b1b" stroke="#888" stroke-width=".6"/>
      <ellipse cx="31" cy="37" rx="7" ry="5" fill="#ffffff"/>
      <path d="M20 31c4-3 10-3 14 0-4 2-10 2-14 0z" fill="#ffffff" opacity=".9"/>
      <g class="mag-head"><circle cx="41" cy="26" r="6" fill="#1b1b1b" stroke="#888" stroke-width=".6"/>
        <path d="M46.5 25l6 1.5-6 1.5z" fill="#2b2b2b" stroke="#aaa" stroke-width=".5"/>
        <circle cx="42.5" cy="24.5" r="1.1" fill="#fff"/></g>
      <path d="M26 43l-1 8M31 43l1 8" stroke="#bbb" stroke-width="1.6" stroke-linecap="round"/>
    </g>
    <path d="M10 53h44" stroke="#41454f" stroke-width="2" stroke-linecap="round"/>`,

  // Nottingham Forest: the tree sways and drops its leaves.
  NFO: `
    <g class="tree">
      <path d="M30 56h4l-.5-16h-3z" fill="#7a4a24"/>
      <path d="M32 44l-7-6M32 46l7-7" stroke="#7a4a24" stroke-width="2"/>
      <circle cx="32" cy="22" r="11" fill="#DD0000"/><circle cx="22" cy="30" r="9" fill="#c40000"/>
      <circle cx="42" cy="30" r="9" fill="#c40000"/><circle cx="32" cy="33" r="8" fill="#e81919"/>
    </g>
    <g class="leaves" fill="#ff3b3b"><ellipse class="leaf l1" cx="22" cy="38" rx="2" ry="1.2"/>
      <ellipse class="leaf l2" cx="40" cy="38" rx="2" ry="1.2"/><ellipse class="leaf l3" cx="31" cy="40" rx="2" ry="1.2"/></g>`,

  // Sunderland: a black cat pounces.
  SUN: `
    <g class="cat">
      <path d="M12 44c-6-1-8-8-4-12 0 4 2 6 5 7" fill="none" stroke="#141414" stroke-width="3" stroke-linecap="round"/>
      <ellipse cx="26" cy="42" rx="14" ry="8" fill="#141414" stroke="#EB172B" stroke-width="1"/>
      <circle cx="41" cy="34" r="8" fill="#141414" stroke="#EB172B" stroke-width="1"/>
      <path d="M35 29l1-8 5 5zM42 26l5-5 1 8z" fill="#141414" stroke="#EB172B" stroke-width="1"/>
      <ellipse cx="38.5" cy="33" rx="1.4" ry="2" fill="#ffd54a"/><ellipse cx="44" cy="33" rx="1.4" ry="2" fill="#ffd54a"/>
      <path d="M18 49v5M24 50v4M31 50v4M36 48v6" stroke="#141414" stroke-width="3.2" stroke-linecap="round"/>
    </g>`,
};

const mascot = (short) => MASCOTS[short]
  ? `<svg class="mascot m-${short}" viewBox="0 0 64 64" aria-hidden="true">${MASCOTS[short]}</svg>` : "";
// The badge with the club's mascot stacked on top of it, hidden: on hover the badge flips
// away, the mascot flips in where it was and plays, then the badge flips back.
const crest = (t, cls = "") =>
  `<span class="crest ${cls}"><img class="crest-badge" src="${BADGE_URL(t.code)}" alt="${esc(t.name)}" loading="lazy" onerror="this.remove()">${mascot(t.short)}</span>`;

// ---------- Data and rendering ------------------------------------------------------------

const od = { data: null, loading: false, metric: store.get("oddsMetric", "cs"), sort: { key: "total", asc: false } };
const METRIC = {
  cs: { field: "cs", total: "Exp. CS", perMatch: 0.5, cell: (v, n) => n > 1 ? v.toFixed(2) : `${Math.round(v * 100)}%`, sum: (v) => v.toFixed(2) },
  goals: { field: "goals", total: "Exp. goals", perMatch: 2.5, cell: (v) => v.toFixed(2), sum: (v) => v.toFixed(1) },
};

// Sum of a metric over some matches; null if any match has no odds.
function sumOf(fixtures, field) {
  if (!fixtures.length || fixtures.some((f) => f[field] == null)) return null;
  return fixtures.reduce((a, f) => a + f[field], 0);
}

async function loadOdds() {
  if (od.loading) return;
  od.loading = true;
  $("#odds-table").innerHTML = `<tbody><tr><td><div class="loading"><div class="ball"></div><p>Loading odds…</p></div></td></tr></tbody>`;
  try {
    od.data = await api("/api/teams");
    renderOdds();
  } catch (err) {
    $("#odds-caption").textContent = err.message;
    $("#odds-table").innerHTML = "";
  } finally {
    od.loading = false;
  }
}

function renderOdds() {
  const d = od.data;
  if (!d) return;
  const m = METRIC[od.metric];
  $$("#odds-metric button").forEach((b) => b.classList.toggle("active", b.dataset.metric === od.metric));
  const range = `GW${d.gw}–GW${d.gw + d.horizon - 1}`;
  $("#odds-eyebrow").innerHTML = `<i></i>Bookmaker odds for ${d.odds[0]} of ${d.odds[1]} matches · ${range}`;
  const when = d.odds_updated ? new Date(d.odds_updated) : null;
  const stamp = when && !isNaN(when)
    ? when.toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })
    : null;
  $("#odds-updated").innerHTML = stamp
    ? `Odds last updated <b>${esc(stamp)}</b> (${ago(when)}).`
    : "We couldn't tell when these odds were last updated.";
  $("#odds-note").classList.toggle("stale", !!when && Date.now() - when > 7 * 864e5);
  $("#odds-caption").textContent =
    `${m === METRIC.cs ? "Clean-sheet chance" : "Expected goals scored"} per match, ${range}` +
    `${stamp ? `, odds as of ${stamp}` : ""}. Click a column to sort.`;

  const rows = d.teams.map((t) => ({
    t,
    gws: d.gws.map((g) => t.fixtures.filter((f) => f.gw === g)),
    cs: sumOf(t.fixtures, "cs"), goals: sumOf(t.fixtures, "goals"),
  }));
  renderLeaders(rows);

  const { key, asc } = od.sort;
  const val = (r) => key === "name" ? r.t.name
    : key === "total" ? r[m.field] ?? -1
    : sumOf(r.gws[Number(key.slice(3))], m.field) ?? -1;
  rows.sort((a, b) => {
    const va = val(a), vb = val(b);
    const c = typeof va === "string" ? va.localeCompare(vb) : va - vb;
    return asc ? c : -c;
  });

  const th = (k, label, cls = "") =>
    `<th data-key="${k}" class="${cls} ${k === key ? "sorted" + (asc ? " asc" : "") : ""}">${label}</th>`;
  $("#odds-table").innerHTML = `
    <thead><tr>${th("name", "Team")}${d.gws.map((g, i) => th(`gw:${i}`, `GW${g}`, "gw")).join("")}${th("total", m.total, "num")}</tr></thead>
    <tbody>${rows.map((r) => `
      <tr class="play-host" data-team="${r.t.short}">
        <td><div class="team-cell">${crest(r.t)}<div class="team-name"><b>${esc(r.t.name)}</b><small>${esc(r.t.short)}</small></div></div></td>
        ${r.gws.map((fs) => oddsCell(fs, m)).join("")}
        <td class="num total"><b>${r[m.field] == null ? "–" : m.sum(r[m.field])}</b></td>
      </tr>`).join("")}
    </tbody>`;
}

// "3 hours ago", "2 days ago"
function ago(date) {
  const mins = Math.round((Date.now() - date) / 6e4);
  if (mins < 1) return "just now";
  const [n, unit] = mins < 60 ? [mins, "minute"] : mins < 1440 ? [Math.round(mins / 60), "hour"] : [Math.round(mins / 1440), "day"];
  return `${n} ${unit}${n === 1 ? "" : "s"} ago`;
}

function oddsCell(fs, m) {
  if (!fs.length) return `<td class="gw blank"><b>–</b><span>Blank</span></td>`;
  const v = sumOf(fs, m.field);
  const opp = fs.map((f) => `${esc(f.opp)} ${f.home ? "H" : "A"}`).join(" + ");
  const title = fs.map((f) => `vs ${f.opp} (${f.home ? "H" : "A"}): clean sheet ${f.cs == null ? "?" : Math.round(f.cs * 100) + "%"}, ` +
    `goals ${f.goals ?? "?"}, conceded ${f.conceded ?? "?"}`).join("\n");
  if (v == null) return `<td class="gw blank" title="${esc(title)}"><b>?</b><span>${opp}</span></td>`;
  const t = Math.max(0, Math.min(1, v / (m.perMatch * fs.length)));
  return `<td class="gw${t > 0.66 ? " hot" : ""}" style="--t:${t.toFixed(3)}" title="${esc(title)}"><b>${m.cell(v, fs.length)}</b><span>${opp}</span></td>`;
}

function renderLeaders(rows) {
  const list = (field, fmt, unit) => {
    const top = rows.filter((r) => r[field] != null).sort((a, b) => b[field] - a[field]).slice(0, 5);
    const max = top.length ? top[0][field] : 1;
    return top.map((r, i) => `
      <li class="leader play-host" style="--d:${i * 60}ms">
        <span class="leader-rank">${i + 1}</span>
        ${crest(r.t, "crest-sm")}
        <span class="leader-name"><b>${esc(r.t.name)}</b>
          <span class="leader-bar"><i style="width:${(100 * r[field] / max).toFixed(1)}%"></i></span></span>
        <span class="leader-val"><b>${fmt(r[field])}</b><small>${unit}</small></span>
      </li>`).join("");
  };
  $("#lead-cs").innerHTML = list("cs", (v) => v.toFixed(2), "exp. CS");
  $("#lead-goals").innerHTML = list("goals", (v) => v.toFixed(1), "exp. goals");
}

$("#odds-metric").addEventListener("click", (e) => {
  const b = e.target.closest("[data-metric]");
  if (!b) return;
  od.metric = b.dataset.metric;
  store.set("oddsMetric", od.metric);
  renderOdds();
});
$("#odds-table").addEventListener("click", (e) => {
  const th = e.target.closest("th[data-key]");
  if (!th) return;
  const k = th.dataset.key;
  od.sort = od.sort.key === k ? { key: k, asc: !od.sort.asc } : { key: k, asc: k === "name" };
  renderOdds();
});

// ---------- Home page: the most in-form player in each position over the last 6 GWs ----------

// Celebration clips live in public/celebrations, named by the player's FPL photo code and
// listed in clips.json. A player without one keeps his face photo.
async function loadClips() {
  try {
    const r = await fetch("/celebrations/clips.json", { cache: "no-cache" });
    return r.ok ? await r.json() : {};
  } catch { return {}; }
}

function clipFailed(video) {
  video.closest(".has-clip")?.classList.remove("has-clip");   // brings his photo back
  video.remove();
}

// Players level on points take turns: one's clip and name show, then fade to the next.
const TURN_MS = 4000;
function takeTurns(card) {
  const names = [...card.querySelectorAll(".form-tie-names strong")];
  const media = [...card.querySelectorAll(".form-tie-media > div")];
  let on = 0;
  const show = () => [names, media].forEach((els) => els.forEach((el, i) => el.classList.toggle("on", i === on)));
  show();
  return setInterval(() => {
    on = (on + 1) % media.length;
    const video = media[on].querySelector("video[autoplay]");
    if (video && !card.classList.contains("off-screen")) { video.currentTime = 0; video.play().catch(() => {}); }   // start his celebration from the top
    show();
  }, TURN_MS);
}

// Clips only play while their card is on screen, so they don't slow down the tables below.
const clipWatcher = new IntersectionObserver((entries) => entries.forEach(({ target, isIntersecting }) => {
  target.classList.toggle("off-screen", !isIntersecting);
  target.querySelectorAll("video[autoplay]").forEach((v) => isIntersecting ? v.play().catch(() => {}) : v.pause());
}));

// Drawn again only when a card's player, points or clip changes, so clips aren't cut off.
const FORM_REFRESH_MS = 2 * 60e3;
const formTurns = new Map(), formShown = new Map();

async function loadFormStats() {
  let d, clips;
  try { [d, clips] = await Promise.all([api("/api/form"), loadClips()]); } catch { return; }  // placeholders stay
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  for (const card of $$(".form-stat")) {
    const all = d.positions[card.dataset.pos] || [];
    const p = all[0];
    if (!p) continue;
    // Level on points: they share the card and take turns on it.
    const tied = all.filter((x) => x.total === p.total).slice(0, 3);
    const ranges = new Set(tied.map((x) => `GW${x.gws[0]}–GW${x.gws.at(-1)}`));
    const range = ranges.size === 1 ? [...ranges][0] : "last 6 gameweeks";
    const shown = JSON.stringify([range, tied.map((x) => [x.id, x.team, x.total, clips[x.code]])]);
    if (formShown.get(card) === shown) continue;
    formShown.set(card, shown);
    clearInterval(formTurns.get(card));
    const badge = (x) => crest({ short: x.team, name: x.team_name, code: x.team_code }, "crest-xs");
    const clip = (x) => clips[x.code] ? `<video class="form-stat-clip" src="/celebrations/${encodeURIComponent(clips[x.code])}"
          muted loop playsinline ${still ? 'preload="metadata"' : "autoplay"} aria-hidden="true"
          onerror="clipFailed(this)"></video>` : "";
    const label = `Most in-form ${card.dataset.pos === "GKP" ? "GK" : card.dataset.pos} · ${range}`;

    card.classList.toggle("is-tie", tied.length > 1);
    if (tied.length > 1) {
      card.classList.remove("has-clip");
      card.innerHTML = `
        <span>${label}</span>
        <div class="form-tie-names">${tied.map((x) => `
          <strong title="${esc(x.team_name)}">${badge(x)}<span>${esc(x.name)}</span></strong>`).join("")}</div>
        <span class="form-stat-pts"><b data-pts>0</b> pts each</span>
        <div class="form-tie-media">${tied.map((x) => `<div class="${clips[x.code] ? "has-clip" : ""}">${face(x, "face-xl")}${clip(x)}</div>`).join("")}</div>`;
      countUp(card.querySelector("[data-pts]"), p.total);
      formTurns.set(card, takeTurns(card));
      watchClips(card);
      continue;
    }
    card.innerHTML = `
      <span>${label}</span>
      <strong class="form-stat-name">${esc(p.name)}</strong>
      <span class="form-stat-team">${badge(p)}${esc(p.team_name)}</span>
      <span class="form-stat-pts"><b data-pts>0</b> pts</span>
      ${face(p, "face-xl")}
      ${clip(p)}`;
    card.classList.toggle("has-clip", !!clips[p.code]);
    countUp(card.querySelector("[data-pts]"), p.total);
    watchClips(card);
  }
}
// The watcher reports a card when it starts watching it, so this also covers a new clip.
function watchClips(card) {
  clipWatcher.unobserve(card);
  clipWatcher.observe(card);
}
loadFormStats();
// Keep up with the matches while the page is open, and catch up when its tab is shown again.
let formLoaded = Date.now();
function refreshForm() {
  if (document.hidden || Date.now() - formLoaded < FORM_REFRESH_MS - 1e3) return;
  formLoaded = Date.now();
  loadFormStats();
}
setInterval(refreshForm, FORM_REFRESH_MS);
document.addEventListener("visibilitychange", refreshForm);

// Tap a team on a touch screen to play its badge animation once (hover does it with a mouse).
const MORPH_MS = 2800;   // keep in step with the badge-out / mascot-in animations in style.css
document.addEventListener("click", (e) => {
  const host = e.target.closest?.(".play-host");
  if (!host || e.target.closest("th") || host.classList.contains("play")) return;
  host.classList.add("play");
  setTimeout(() => host.classList.remove("play"), MORPH_MS);
});

// ---------- Tabs ------------------------------------------------------------------------

function setView(view) {
  if (document.body.dataset.view === view) return;
  document.body.dataset.view = view;
  $("#odds-view").hidden = view !== "odds";
  $$(".tabs [data-view]").forEach((a) => a.classList.toggle("active", a.dataset.view === view));
  if (view === "odds" && !od.data) loadOdds();
  scrollTo({ top: 0 });
}
const viewFromHash = () => setView(location.hash === "#odds" ? "odds" : "players");
addEventListener("hashchange", viewFromHash);
document.body.dataset.view = "players";
viewFromHash();
