/* DOMISTAV Tendry — dashboard. Vše běží v prohlížeči; ★/👎 se ukládají
   v localStorage a volitelně synchronizují přes PRIVÁTNÍ GitHub Gist
   uživatele (token jen se scope gist, vložený na každém zařízení).
   Do veřejného repozitáře se o zájmech uživatele nezapisuje nic. */
"use strict";

const LS_WATCH = "dt.watchlist";
const LS_SEEN = "dt.lastVisit";
const LS_DISLIKE = "dt.dislikes";
const LS_SYNC = "dt.sync";        // {token, gistId}
const LS_DOC = "dt.syncDoc";      // {watch:{id:{ts,on}}, dislikes:{id:{ts,on,fp}}}
const SYNC_FILE = "domistav-tendry-sync.json";

const $ = (id) => document.getElementById(id);
const state = {
  tenders: [],
  changes: {},   // centrální archiv změn (docs/data/changes.json, git)
  watch: new Set(),      // naplní deriveFromDoc() ze syncDoc
  // 👎 odmítnuté: id → otisk zakázky {cpv, ico, toks, title} uložený
  // v okamžiku odmítnutí (přežije i zmizení zakázky z dat)
  dislikes: {},          // naplní deriveFromDoc() ze syncDoc
  df: new Map(),      // dokumentová četnost tokenů v aktuálních datech
  model: null,        // agregát odmítnutí (počty CPV skupin / IČO / tokenů)
  lastVisit: localStorage.getItem(LS_SEEN) || "",
};
// úklid úložiště starší klientské detekce změn
localStorage.removeItem("dt.snapshots");
localStorage.removeItem("dt.changes");

const fmtKc = new Intl.NumberFormat("cs-CZ", { maximumFractionDigits: 0 });
const todayISO = new Date().toISOString().slice(0, 10);

function daysTo(deadline) {
  if (!deadline) return null;
  const d = new Date(deadline.slice(0, 10) + "T23:59:59");
  return Math.ceil((d - new Date()) / 86400000);
}

/* ── synchronizace ★/👎 mezi zařízeními (privátní GitHub Gist) ───────────
   Dokument nese u každé položky časovou značku; sloučení = novější
   vyhrává (funguje i offline, historie odznačení se zachovává).
   Bez nastaveného tokenu vše běží dál čistě v localStorage. */

const syncDoc = (() => {
  const d = JSON.parse(localStorage.getItem(LS_DOC) || "null")
    || { watch: {}, dislikes: {}, hidden: {}, ucast: {} };
  d.hidden = d.hidden || {};   // migrace dokumentů z doby před 🚫
  d.ucast = d.ucast || {};     // 📨 podal jsem nabídku (od 17. 11. 2026)
  // migrace starších úložišť bez časových značek
  const now = Date.now();
  for (const id of JSON.parse(localStorage.getItem(LS_WATCH) || "[]")) {
    if (!d.watch[id]) d.watch[id] = { ts: now, on: true };
  }
  const oldDis = JSON.parse(localStorage.getItem(LS_DISLIKE) || "{}");
  for (const id of Object.keys(oldDis)) {
    if (!d.dislikes[id]) d.dislikes[id] = { ts: now, on: true, fp: oldDis[id] };
  }
  return d;
})();

// sync po pull ze vzdáleného zařízení musí překreslit i AI výběr
function deriveFromDoc() {
  state.watch = new Set(
    Object.keys(syncDoc.watch).filter((id) => syncDoc.watch[id].on));
  state.dislikes = {};
  for (const [id, e] of Object.entries(syncDoc.dislikes)) {
    if (e.on) state.dislikes[id] = e.fp;
  }
  // 🚫 nemám zájem: skrytí konkrétní zakázky bez učení (na rozdíl od 👎)
  state.noInterest = new Set(
    Object.keys(syncDoc.hidden).filter((id) => syncDoc.hidden[id].on));
  // 📨 ruční účasti: id → {cena, t: otisk zakázky} — přežije i zmizení
  // zakázky z dat; NIKDY se nezapisuje do veřejného repozitáře
  state.mojeRucne = {};
  for (const [id, e] of Object.entries(syncDoc.ucast || {})) {
    if (e.on) state.mojeRucne[id] = e;
  }
}

function persistDoc() {
  localStorage.setItem(LS_DOC, JSON.stringify(syncDoc));
  localStorage.setItem(LS_WATCH, JSON.stringify([...state.watch]));
  localStorage.setItem(LS_DISLIKE, JSON.stringify(state.dislikes));
  schedulePush();
}

function mergeDocs(remote) {
  let changed = false, localNewer = false;
  for (const kind of ["watch", "dislikes", "hidden", "ucast"]) {
    syncDoc[kind] = syncDoc[kind] || {};
    const loc = syncDoc[kind], rem = (remote || {})[kind] || {};
    for (const [id, e] of Object.entries(rem)) {
      if (!loc[id] || e.ts > loc[id].ts) { loc[id] = e; changed = true; }
    }
    for (const id of Object.keys(loc)) {
      if (!rem[id] || loc[id].ts > rem[id].ts) localNewer = true;
    }
  }
  return { changed, localNewer };
}

const gistApi = (path, opts = {}) => {
  const cfg = JSON.parse(localStorage.getItem(LS_SYNC) || "null");
  if (!cfg || !cfg.token) return Promise.reject(new Error("bez tokenu"));
  return fetch("https://api.github.com" + path, {
    ...opts,
    headers: {
      Authorization: "Bearer " + cfg.token,
      Accept: "application/vnd.github+json",
      ...(opts.body ? { "Content-Type": "application/json" } : {}),
    },
  }).then((r) => {
    if (!r.ok) throw new Error("GitHub API " + r.status);
    return r.json();
  });
};

let pushTimer = null;
function schedulePush() {
  const cfg = JSON.parse(localStorage.getItem(LS_SYNC) || "null");
  if (!cfg || !cfg.gistId) return;
  clearTimeout(pushTimer);
  pushTimer = setTimeout(() => {
    gistApi("/gists/" + cfg.gistId, {
      method: "PATCH",
      body: JSON.stringify({
        files: { [SYNC_FILE]: { content: JSON.stringify(syncDoc) } },
      }),
    }).then(() => setSyncStatus("✓ synchronizováno"))
      .catch((e) => setSyncStatus("⚠ " + e.message));
  }, 1500);
}

async function syncPull() {
  const cfg = JSON.parse(localStorage.getItem(LS_SYNC) || "null");
  if (!cfg || !cfg.token) return;
  try {
    if (!cfg.gistId) {
      const gists = await gistApi("/gists?per_page=100");
      const mine = gists.find((g) => g.files && g.files[SYNC_FILE]);
      if (mine) cfg.gistId = mine.id;
      else {
        const made = await gistApi("/gists", {
          method: "POST",
          body: JSON.stringify({
            description: "DOMISTAV Tendry — synchronizace oblíbených (soukromé)",
            public: false,
            files: { [SYNC_FILE]: { content: JSON.stringify(syncDoc) } },
          }),
        });
        cfg.gistId = made.id;
      }
      localStorage.setItem(LS_SYNC, JSON.stringify(cfg));
    }
    const gist = await gistApi("/gists/" + cfg.gistId);
    const file = gist.files && gist.files[SYNC_FILE];
    const remote = file && file.content ? JSON.parse(file.content) : null;
    const { changed, localNewer } = mergeDocs(remote);
    if (changed) {
      deriveFromDoc();
      localStorage.setItem(LS_DOC, JSON.stringify(syncDoc));
      buildModel();
      renderAll();
    }
    if (localNewer) schedulePush();
    setSyncStatus("✓ synchronizováno");
  } catch (e) {
    setSyncStatus("⚠ " + e.message);
  }
}

function setSyncStatus(msg) {
  const el = $("sync-status");
  if (el) el.textContent = msg;
  const btn = $("sync-btn");
  if (btn) btn.classList.toggle(
    "on", !!JSON.parse(localStorage.getItem(LS_SYNC) || "null"));
}

function saveWatch() {
  const now = Date.now();
  for (const id of state.watch) {
    if (!syncDoc.watch[id] || !syncDoc.watch[id].on) {
      syncDoc.watch[id] = { ts: now, on: true };
    }
  }
  for (const id of Object.keys(syncDoc.watch)) {
    if (syncDoc.watch[id].on && !state.watch.has(id)) {
      syncDoc.watch[id] = { ts: now, on: false };  // historie zůstává
    }
  }
  persistDoc();
}

/* ── učení relevance z odmítnutých (vše jen v prohlížeči) ────────────────
   Odmítnutí uloží otisk zakázky; z otisků se počítají četnosti CPV skupin,
   zadavatelů a výrazných slov názvu. Opakují-li se, podobné zakázky se
   skrývají (sledované ★ nikdy). Filtr „jen odmítnuté 👎" vše zpřístupní. */

function saveNoInterest() {
  const now = Date.now();
  for (const id of state.noInterest) {
    if (!syncDoc.hidden[id] || !syncDoc.hidden[id].on) {
      syncDoc.hidden[id] = { ts: now, on: true };
    }
  }
  for (const id of Object.keys(syncDoc.hidden)) {
    if (syncDoc.hidden[id].on && !state.noInterest.has(id)) {
      syncDoc.hidden[id] = { ts: now, on: false };  // historie zůstává
    }
  }
  persistDoc();
}

function saveDislikes() {
  const now = Date.now();
  for (const [id, fp] of Object.entries(state.dislikes)) {
    if (!syncDoc.dislikes[id] || !syncDoc.dislikes[id].on) {
      syncDoc.dislikes[id] = { ts: now, on: true, fp };
    }
  }
  for (const id of Object.keys(syncDoc.dislikes)) {
    if (syncDoc.dislikes[id].on && !(id in state.dislikes)) {
      syncDoc.dislikes[id] = { ...syncDoc.dislikes[id], ts: now, on: false };
    }
  }
  persistDoc();
}

const STOP = new Set(("oprava opravy oprav rekonstrukce stavebni prace praci " +
  "stavba stavby vystavba modernizace udrzba dodavka dodavky dodani sluzby " +
  "zajisteni provedeni provadeni budovy budova objektu objekt mesto mesta " +
  "obec obce kraj kraje etapa cast casti projekt zhotovitel verejna zakazka " +
  "zakazky ulice namesti areal system zarizeni vymena snizeni zvyseni nova " +
  "novy nove pro nad pod").split(" "));

function norm(s) {
  return String(s || "").normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

// výrazná slova názvu: dost dlouhá, mimo stopslova a mimo slova
// běžná napříč aktuálními zakázkami (df filtr vyřadí obecné výrazy)
function titleTokens(title) {
  const limit = Math.max(4, Math.round(state.tenders.length * 0.01));
  return [...new Set(norm(title).split(" "))].filter((w) =>
    w.length >= 4 && !STOP.has(w) &&
    (state.df.get(w) || 0) <= limit);
}

function fingerprint(t) {
  return {
    cpv: [...new Set((t.cpv || []).map((c) => String(c).slice(0, 4)))],
    ico: t.authority_ico || "",
    toks: titleTokens(t.title),
    title: t.title,
  };
}

function buildDf() {
  state.df = new Map();
  for (const t of state.tenders) {
    for (const w of new Set(norm(t.title).split(" "))) {
      if (w.length >= 4) state.df.set(w, (state.df.get(w) || 0) + 1);
    }
  }
}

function buildModel() {
  const m = { cpv: new Map(), ico: new Map(), tok: new Map() };
  const inc = (map, k) => k && map.set(k, (map.get(k) || 0) + 1);
  for (const fp of Object.values(state.dislikes)) {
    (fp.cpv || []).forEach((g) => inc(m.cpv, g));
    inc(m.ico, fp.ico);
    (fp.toks || []).forEach((w) => inc(m.tok, w));
  }
  state.model = m;
}

// Důvod skrytí: přímé odmítnutí, nebo odhad podle opakovaných odmítnutí.
// Prahy jsou záměrně konzervativní; sledované ★ se odhadem nikdy neskryjí.
function irrelevance(t) {
  if (state.dislikes[t.id]) return "odmítnuto 👎";
  if (state.watch.has(t.id) || !state.model) return null;
  const m = state.model;
  // CPV 45* = stavební práce, jádro oboru — takové zakázky se odhadem
  // podle CPV/zadavatele NIKDY neskrývají (jen přímo, či shodou názvu)
  const has45 = (t.cpv || []).some((c) => String(c).startsWith("45"));
  if (!has45) {
    for (const g of new Set((t.cpv || []).map((c) => String(c).slice(0, 4)))) {
      if (!g.startsWith("45") && (m.cpv.get(g) || 0) >= 2) {
        return `odhad: CPV ${g}* odmítnuto ${m.cpv.get(g)}×`;
      }
    }
    const icoN = m.ico.get(t.authority_ico || "") || 0;
    if (icoN >= 3) return `odhad: zadavatel odmítnut ${icoN}×`;
  }
  const hits = titleTokens(t.title).filter((w) => (m.tok.get(w) || 0) >= 2);
  if (hits.length >= 2) return `odhad: název podobný odmítnutým (${hits.join(", ")})`;
  return null;
}

async function load() {
  try {
    // no-cache = vždy revalidace přes ETag (na Pages levné 304); bez ní
    // prohlížeč heuristicky drží starý JSON i po denní aktualizaci
    const j = (url) => fetch(url, { cache: "no-cache" }).then((r) => r.json());
    const [tenders, meta, changes, comp, smlouvy, dok, ai, uc] = await Promise.all([
      j("data/tenders.json"),
      j("data/meta.json"),
      j("data/changes.json").catch(() => ({})),
      j("data/competition.json").catch(() => []),
      j("data/smlouvy.json").catch(() => ({})),
      j("data/dokumenty.json").catch(() => ({})),
      j("data/ai_filter.json").catch(() => ({})),
      j("data/ucasti.json").catch(() => ({})),
    ]);
    state.ucasti = (uc && uc.ucasti) || {};
    state.tenders = tenders;
    state.changes = changes || {};
    state.comp = comp || [];
    state.smlouvy = (smlouvy && smlouvy.links) || {};
    state.prilohy = (smlouvy && smlouvy.prilohy) || {};
    state.zd = (dok && dok.zd) || {};
    state.zpravy = (dok && dok.zpravy) || {};
    state.oblibene = (smlouvy && smlouvy.oblibene) || {};
    state.ai = (ai && ai.verdikty) || {};
    buildDf();
    buildModel();
    renderMeta(meta);
  } catch (e) {
    $("meta-line").textContent = "Data se nepodařilo načíst.";
    showError(["Chyba načtení dat: " + e.message]);
    return;
  }
  renderAll();
  localStorage.setItem(LS_SEEN, todayISO); // až po vykreslení badge „nové"
}

function renderAll() {
  render();
  renderAI();
  renderComp();
  renderUcasti();
}

function renderMeta(meta) {
  $("meta-line").textContent = meta.updated
    ? "Aktualizováno " +
      new Date(meta.updated).toLocaleString("cs-CZ", {
        day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit",
      }) +
      " · zdroje: ISVZ · profily · NEN"
    : "Data zatím nebyla vygenerována (čeká se na první běh).";
  if (meta.errors && meta.errors.length) showError(meta.errors);
}

function showError(errors) {
  const b = $("error-banner");
  b.hidden = false;
  b.textContent = "Upozornění zdrojů dat: " + errors.join(" · ");
}

function isNew(t) {
  return state.lastVisit && t.published && t.published > state.lastVisit;
}

const CHANGED_DAYS = 7;
function changesOf(t) {
  return state.changes[t.id] || [];
}
function changedRecently(t) {
  const ch = changesOf(t);
  if (!ch.length) return false;
  const limit = new Date(Date.now() - CHANGED_DAYS * 86400000)
    .toISOString().slice(0, 10);
  return ch.some((c) => c.date >= limit);
}

function fmtDate(s) {
  if (!s) return "";
  const [d, t] = [s.slice(0, 10), s.slice(11, 16)];
  return d.split("-").reverse().join(".") + (t ? " " + t : "");
}

function passes(t) {
  const q = $("f-q").value.trim().toLowerCase();
  if (q && !(t.title + " " + t.authority).toLowerCase().includes(q)) return false;

  const kind = $("f-kind").value;
  if (kind && t.kind !== kind) return false;

  // rychlý filtr klikem na kartu „nových" v horní statistice
  if (state.quickNew && !isNew(t)) return false;

  // AI filtr: verdikt „ne" se skrývá (sledované ★ nikdy); přepínač
  // „vč. AI-vyřazených" vše zobrazí — data se nemažou, jen skrývají
  const ai = (state.ai || {})[t.id];
  if (ai && ai.verdikt === "ne" && !$("f-ai").checked
      && !state.watch.has(t.id)) return false;

  // vzdálenost sliderem; poloha neurčena dle checkboxu (nezahazovat tiše)
  if (t.loc_unknown) {
    if (!$("t-unknown").checked) return false;
  } else if (!(t.dist_km != null && t.dist_km <= +$("t-dist").value)) {
    return false;
  }

  // cenové rozpětí v mil.; horní slider na maximu = bez stropu;
  // zakázky bez hodnoty se zobrazují vždy (štítek „hodnota neuvedena")
  if (t.value != null) {
    const m = t.value / 1e6;
    if (m < +$("t-min").value) return false;
    const max = +$("t-max").value;
    if (max < +$("t-max").max && m > max) return false;
  }

  if ($("f-active").checked && t.expired) return false;
  if ($("f-watch").checked && !state.watch.has(t.id)) return false;
  if ($("f-changed").checked && !changedRecently(t)) return false;

  // relevance a zájem: běžný pohled skrývá odmítnuté 👎, odhadem
  // nerelevantní i 🚫 „nemám zájem"; filtr „jen odmítnuté" zobrazí
  // právě je (kontrola, že nic neuteklo, a možnost vrátit zpět)
  const irr = irrelevance(t);
  const noInt = state.noInterest.has(t.id);
  if ($("f-disliked").checked) return !!irr || noInt;
  return !irr && !noInt;
}

function rowHTML(t) {
  const dn = daysTo(t.deadline);
  let due;
  if (t.expired || (dn != null && dn < 0)) {
    due = `<span class="due gone">–<small>po lhůtě</small></span>`;
  } else if (dn == null) {
    // bez lhůty aspoň datum vyhlášení — je hned vidět, zda není staré
    // (pokyn 6. 12. 2026); nad 60 dní se štítek tlumí jako podezřelý
    const pd = t.published ? Math.max(0, Math.floor(
      (new Date() - new Date(t.published.slice(0, 10) + "T00:00:00")) / 86400000)) : null;
    const old = pd != null && pd > 60;
    const pub = t.published
      ? `<small class="pub${old ? " old" : ""}">vyhl. ${fmtDate(t.published)}${old ? ` · ${pd} d` : ""}</small>`
      : `<small class="pub old">vyhlášení neznámé</small>`;
    const tip = t.published
      ? `Lhůta pro podání nabídek není ve zdroji uvedena. Vyhlášeno ${fmtDate(t.published)} (před ${pd} dny)${old ? " — pravděpodobně už po lhůtě, ověřte u zadavatele" : ""}.`
      : "Lhůta ani datum vyhlášení nejsou ve zdroji uvedeny — ověřte u zadavatele.";
    due = `<span class="due${old ? " stale" : ""}" title="${esc(tip)}">?<small>lhůta neuvedena</small>${pub}</span>`;
  } else {
    const cls = dn <= 7 ? "due soon" : "due";
    due = `<span class="${cls}">${dn} d<small>do ${t.deadline.slice(0, 10)
      .split("-").reverse().join(".")}</small></span>`;
  }
  const val = t.no_value || t.value == null
    ? `<span class="val">—<small>hodnota neuvedena</small></span>`
    : `<span class="val">${fmtKc.format(t.value)}<small>Kč bez DPH</small></span>`;
  const star = state.watch.has(t.id) ? "star on" : "star";
  const nuts = t.dist_km != null
    ? `<span class="tag dist">~${t.dist_km} km</span>` : "";
  const noNuts = t.loc_unknown
    ? `<span class="tag" title="Místo plnění se nepodařilo určit — zakázka ponechána">poloha neurčena</span>` : "";
  const title = t.url
    ? `<a href="${t.url}" target="_blank" rel="noopener">${esc(t.title)}</a>`
    : esc(t.title);

  const changed = changedRecently(t);
  const badges =
    (isNew(t) ? '<span class="badge-new">nové</span>' : "") +
    (changed ? '<span class="badge-chg">změna ZD</span>' : "");

  const visit = t.site_visit
    ? `<span class="tag visit">Prohlídka ${esc(fmtDate(t.site_visit))}</span>` : "";
  const clar = t.clarifications
    ? `<span class="tag clar">Vysvětlení ZD: ${t.clarifications}×</span>` : "";

  const disliked = !!state.dislikes[t.id];
  const irrBadge = $("f-disliked").checked
    ? (state.noInterest.has(t.id)
        ? '<span class="tag irr">nemám zájem</span>'
        : `<span class="tag irr">${esc(irrelevance(t) || "")}</span>`)
    : "";

  const chs = changesOf(t);
  const history = chs.length
    ? `<details class="hist"${changed ? " open" : ""}>
        <summary>Historie změn (${chs.length})</summary>
        <ul>${chs.slice().reverse().map((c) =>
          `<li><b>${esc(fmtDate(c.date))}</b> ${esc(c.label)}: ` +
          `<s>${esc(c.old)}</s> → <b>${esc(c.new)}</b></li>`).join("")}
        </ul></details>`
    : "";

  return `<li class="row${t.expired ? " expired" : ""}" data-id="${esc(t.id)}">
    <div class="head">
      <h2>${title}${badges}</h2>
      <div class="auth">${esc(t.authority)}</div>
      <div class="tags">
        <span class="tag ${t.kind === "VZ" ? "vz" : "vzmr"}">${t.kind}</span>
        ${nuts}${noNuts}
        ${t.kw_match ? '<span class="tag kw" title="Zachyceno podle názvu, CPV neodpovídá stavebním pracím">dle názvu</span>' : ""}
        ${t.link_dead ? '<span class="tag" title="Stránka detailu opakovaně vrací 404 — zakázka byla vyřazena z aktivních">odkaz nedostupný</span>' : ""}
        ${t.no_activity ? '<span class="tag" title="Registrové torzo bez lhůty a stavu — ověřeno u zdroje (NEN/profil zadavatele) jako neaktivní; 21 dní se denně přeověřuje">neaktivní (ověřeno)</span>' : ""}
        ${(() => {
          const ai = (state.ai || {})[t.id];
          if (!ai) return "";
          if (ai.verdikt === "ne") return `<span class="tag ai-ne" title="${esc(ai.duvod)}">AI: nerelevantní</span>`;
          if (ai.verdikt === "nejisto") return `<span class="tag ai-nejisto" title="${esc(ai.duvod)}">AI: nejisté</span>`;
          return "";
        })()}
        ${(t.cpv || []).slice(0, 2).map((c) => `<span class="tag">CPV ${esc(c)}</span>`).join("")}
        ${visit}${clar}${irrBadge}
      </div>
      ${zdLine(t)}
      ${watchedContractLine(t)}
      ${biddersHTML(t)}
      ${history}
    </div>
    ${val}
    ${due}
    <span class="acts">
      <button class="${star}" title="Sledovat" aria-pressed="${state.watch.has(t.id)}">★</button>
      <button class="podano${state.mojeRucne[t.id] ? " on" : ""}" title="Podal jsem nabídku — zařadí zakázku do záložky Moje účasti (výsledek se dopáruje sám; jen v prohlížeči/soukromém Gistu)" aria-pressed="${!!state.mojeRucne[t.id]}">📨</button>
      <button class="nozajem${state.noInterest.has(t.id) ? " on" : ""}" title="Nemám zájem — skrýt tuto konkrétní zakázku (bez vlivu na učení; synchronizuje se mezi zařízeními)" aria-pressed="${state.noInterest.has(t.id)}">🚫</button>
      <button class="thumb${disliked ? " on" : ""}" title="Označit jako nerelevantní — podobné zakázky se přestanou zobrazovat" aria-pressed="${disliked}">👎</button>
    </span>
  </li>`;
}

// Nabídky účastníků řízení (z XML profilů zadavatelů) — kdo podává
// nabídky a za kolik; funguje v Zakázkách, AI výběru i Konkurenci.
// Tabulka: pořadí · účastník · nabídka bez DPH · koeficient k předpokládané
// hodnotě · o kolik % byla nabídka dražší než vítězná · stav (vyloučen /
// odstoupil s důvodem). Řazení: hodnocení účastníci dle pořadí (pak ceny),
// vyloučení a odstoupivší na konec. nase = ručně zadaná naše cena (📨).
function biddersHTML(x, open, nase) {
  if (!x.bidders || !x.bidders.length) return "";
  const bs = x.bidders.map((b) =>
    (jeMoje(b) && b.cena == null && nase != null)
      ? { ...b, cena: nase, cena_zdroj: "rucne" } : b);
  // řazení dle nabídkové ceny od nejnižší VČETNĚ vyloučených (pokyn
  // uživatele: vyloučená nejlevnější firma patří nahoru, s jasným
  // označením u ceny); bez ceny na konec dle pořadí
  const mimo = (b) => !!(b.vyloucen || b.odstoupil);
  bs.sort((a, b) => (a.cena ?? 1e18) - (b.cena ?? 1e18)
    || (a.poradi ?? 1e9) - (b.poradi ?? 1e9));
  // vítěz: příznak vybrán, jinak IČO vítěze z výsledku (profily vybran nenesou)
  const winIcos = (x.winner_ico || "").split(";").map((s) => s.trim()).filter(Boolean);
  const jeVitez = (b) => !!b.vybran || (!!b.ico && winIcos.includes(b.ico));
  const vit = bs.find((b) => jeVitez(b) && b.cena != null);
  const vitCena = vit ? vit.cena
    : (x.winner_cena ?? (x.estimated ? null : x.price_contracted));
  // pořadí jen když ho zadavatel uvedl aspoň u dvou účastníků (osamocené
  // číslo z ISVZ bývá pořadí v jiné části / nesmysl — „7." u jediné firmy)
  const sPoradim = bs.filter((b) => b.poradi != null).length >= 2;
  const pct = (v) => (v > 0 ? "+" : v < 0 ? "−" : "±")
    + Math.abs(v).toLocaleString("cs-CZ", { maximumFractionDigits: 1 }) + " %";
  const radky = bs.map((b) => {
    const koef = b.cena != null && x.value
      ? (b.cena / x.value).toLocaleString("cs-CZ", { minimumFractionDigits: 3, maximumFractionDigits: 3 }) : "";
    let rozdil = "";
    if (jeVitez(b)) rozdil = "vítěz";
    else if (b.cena != null && vitCena) {
      const r = Math.round((b.cena / vitCena - 1) * 1000) / 10;
      rozdil = `<span class="${r >= 0 ? "dr" : "lev"}">${pct(r)}</span>`;
    }
    const stav = b.odstoupil ? ` <span class="mimo-st" title="${esc(b.duvod || "")}">odstoupila</span>`
      : b.vyloucen ? ` <span class="mimo-st" title="${esc(b.duvod || "")}">vyloučena</span>` : "";
    const zdroj = b.cena_zdroj === "dokument" ? ' title="Cena vytěžena z dokumentu řízení (písemná zpráva / oznámení o výběru) — ověřte v dokumentu"'
      : b.cena_zdroj === "rucne" ? ' title="Naše cena zadaná ručně (📨)"' : "";
    return `<tr class="${jeMoje(b) ? "moje" : ""}${mimo(b) ? " mimo" : ""}${jeVitez(b) ? " vitez" : ""}">`
      + `<td class="num" title="pořadí dle hodnocení zadavatele">${sPoradim && b.poradi != null ? b.poradi + "." : ""}</td>`
      + `<td>${esc(b.nazev)}${jeVitez(b) ? " 🏆" : ""}${b.ico ? ` <small>IČO ${esc(b.ico)}</small>` : ""}${jeMoje(b) ? ' <small class="my">(my)</small>' : ""}`
      + (mimo(b) && b.duvod ? `<div class="duvod">${esc(b.duvod)}</div>` : "") + "</td>"
      + `<td class="num"${zdroj}>${b.cena != null ? fmtKc.format(b.cena) + (b.cena_zdroj ? "*" : "") : "—"}${stav}</td>`
      + `<td class="num">${koef}</td><td class="num">${rozdil}</td></tr>`;
  }).join("");
  const sCenou = bs.filter((b) => b.cena != null).length;
  const zDok = bs.some((b) => b.cena_zdroj === "dokument");
  const vylouc = bs.filter(mimo).length;
  const pozn = [
    zDok ? `* ceny vytěženy z${x.ceny_dok ? ` <a href="${esc(x.ceny_dok)}" target="_blank" rel="noopener">dokumentu řízení</a>` : " dokumentu řízení"} — orientační, ověřte` : "",
    sCenou < bs.length ? "ceny, které zadavatel nezveřejnil, chybí" : "",
    !x.value ? "koeficient nelze — předpokládaná hodnota neuvedena" : "",
  ].filter(Boolean).join(" · ");
  return `<details class="hist nabidky"${open ? " open" : ""}><summary>Nabídky účastníků (${bs.length}${sCenou ? `, s cenou ${sCenou}` : ""}${vylouc ? `, vyloučeno/odstoupilo ${vylouc}` : ""})</summary>
    <div class="tw"><table class="bids"><thead><tr><th>#</th><th>Účastník</th><th>Nabídka<br><small>Kč bez DPH</small></th><th title="Nabídková cena / předpokládaná hodnota">Koef.<br><small>k předpokl. h.</small></th><th title="O kolik % byla nabídka dražší (+) či levnější (−) než vítězná">vs. vítěz</th></tr></thead><tbody>${radky}</tbody></table></div>
    ${pozn ? `<small class="pozn">${pozn}</small>` : ""}</details>`;
}

// identita firmy VÝHRADNĚ dle IČO (Domistav HK vs. Domistav CZ)
const FIRMA_ICO = "26007177";
// NEN záznamy nesou místo IČO jen id subjektu v NEN (viz config.py)
const FIRMA_NIPEZ_IDS = ["d2a936f7-5dc2-4f70-99bf-fbac8905afb6"];
function jeMoje(b) {
  return b.ico === FIRMA_ICO || (b.icos || []).includes(FIRMA_ICO)
    || FIRMA_NIPEZ_IDS.includes(b.nid);
}

// Smlouva k OBLÍBENÉ ★ zakázce dohledaná v Registru smluv (párování
// běží 90 dní po lhůtě; data/smlouvy.json → oblibene).
function watchedContractLine(t) {
  const s = (state.oblibene || {})[t.id];
  if (!s) return "";
  return `<div class="zd">🏆 smlouva podepsána ${esc(fmtDate(s.date))}: ${esc(s.dodavatel || "?")}${s.price ? ` — <b>${fmtKc.format(s.price)} Kč bez DPH</b>` : ""} · <a href="${esc(s.url)}" target="_blank" rel="noopener">registr smluv</a></div>`;
}

// Řádek s poli vytěženými ze zadávací dokumentace (data/dokumenty.json).
function zdLine(t) {
  const zd = (state.zd || {})[t.id];
  if (!zd || !zd.doc_url) return "";
  const parts = [];
  if (zd.misto) parts.push("místo: " + esc(zd.misto));
  if (zd.termin) parts.push("termín: " + esc(zd.termin));
  if (zd.hodnota) parts.push("hodnota: " + fmtKc.format(zd.hodnota) + " Kč");
  return `<div class="zd" title="Automaticky vytěženo ze zadávací dokumentace — orientační, ověřte v dokumentu">
    <a href="${esc(zd.doc_url)}" target="_blank" rel="noopener">📄 zadávací dokumentace</a>${parts.length ? " · " + parts.join(" · ") : ""}</div>`;
}

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// dvojitý slider: jezdce se nesmí překřížit + vybarvení rozsahu na dráze
function dualSync(minEl, maxEl, fillEl, changed) {
  if (+minEl.value > +maxEl.value) {
    if (changed === maxEl) maxEl.value = minEl.value;
    else minEl.value = maxEl.value;
  }
  const lo = +minEl.min, hi = +minEl.max;
  const a = ((+minEl.value - lo) / (hi - lo)) * 100;
  const b = ((+maxEl.value - lo) / (hi - lo)) * 100;
  fillEl.style.left = a + "%";
  fillEl.style.width = Math.max(0, b - a) + "%";
}

function render() {
  dualSync($("t-min"), $("t-max"), $("t-fill"), null);
  // zvýraznění aktivních rychlých filtrů na kartách statistik
  $("stat-new").classList.toggle("on", !!state.quickNew);
  $("stat-watch").classList.toggle("on", $("f-watch").checked);
  $("stat-changed").classList.toggle("on", $("f-changed").checked);
  $("stat-hidden").classList.toggle("on", $("f-disliked").checked);
  $("t-dist-val").textContent = $("t-dist").value;
  $("t-min-val").textContent = $("t-min").value;
  $("t-max-val").textContent =
    +$("t-max").value >= +$("t-max").max ? "∞" : $("t-max").value;
  const shown = state.tenders.filter(passes);
  $("list").innerHTML = shown.map(rowHTML).join("");
  $("empty").hidden = shown.length > 0;

  const active = state.tenders.filter((t) => !t.expired);
  $("st-active").textContent = active.length;
  $("st-new").textContent = active.filter(isNew).length;
  $("st-watch").textContent =
    state.tenders.filter((t) => state.watch.has(t.id)).length;
  $("st-week").textContent = active.filter((t) => {
    const d = daysTo(t.deadline);
    return d != null && d >= 0 && d <= 7;
  }).length;
  $("st-changed").textContent = state.tenders.filter(changedRecently).length;
  $("st-hidden").textContent = state.tenders.filter(
    (t) => irrelevance(t) || state.noInterest.has(t.id)).length;
}

/* ── Konkurence ─────────────────────────────────────────────────────────── */

// Vazba na Registr smluv (data/smlouvy.json) — dodatky a verifikace cen.
function linkOf(c) {
  const s = state.smlouvy || {};
  // sloučená duplicita: vazba může viset na id sloučeného záznamu
  return s[c.id] || (c.slouceno || []).map((i) => s[i]).find(Boolean);
}

// Poměr ceny k předpokládané hodnotě (vítězná / naše nabídka) — tag.
function pomer(cena, hodnota) {
  return cena && hodnota ? Math.round(cena / hodnota * 1000) / 10 : null;
}
function pomerHTML(cena, hodnota, co) {
  const p = pomer(cena, hodnota);
  if (p == null) return "";
  return `<span class="tag pomer${p < 100 ? " down" : " up"}" title="${esc(co)} / předpokládaná hodnota ${fmtKc.format(hodnota)} Kč bez DPH">${esc(co)}: ${p.toLocaleString("cs-CZ")} % předpokl. hodnoty</span>`;
}

// Přílohy smlouvy z Registru smluv (SoD, často i oceněný výkaz výměr
// vítěze). Pravděpodobné rozpočty dle názvu souboru jsou zvýrazněné;
// rozpočet bývá i uvnitř jediného PDF smlouvy — proto vždy všechny.
function prilohyHTML(x) {
  const l = linkOf(x);
  const page = (l && l.url) || x.registr_url || "";
  if (!page) return "";
  const pr = (state.prilohy || {})[page];
  if (!pr || !pr.length) {
    return `<div class="zd"><a href="${esc(page)}" target="_blank" rel="noopener">📄 smlouva v registru smluv</a></div>`;
  }
  const rozp = pr.filter((p) => p.rozpocet).length;
  const items = pr.slice().sort((a, b) => !!b.rozpocet - !!a.rozpocet).map((p) =>
    `<li>${p.rozpocet ? "📊 " : ""}<a href="${esc(p.url)}" target="_blank" rel="noopener">${esc(p.nazev)}</a></li>`).join("");
  return `<details class="hist"${rozp ? " open" : ""}><summary>📎 Přílohy smlouvy (${pr.length})${rozp ? ` · 📊 pravděpodobně rozpočet / výkaz výměr: ${rozp}` : ""}</summary><ul>${items}<li><small>Položkový rozpočet bývá i součástí PDF smlouvy · <a href="${esc(page)}" target="_blank" rel="noopener">stránka smlouvy</a></small></li></ul></details>`;
}

// Cena včetně dodatků — používají ji slidery i agregace TOP firem.
function effPrice(c) {
  if (c.price_contracted == null) return null;
  const l = linkOf(c);
  return c.price_contracted + (l && l.amendments_total ? l.amendments_total : 0);
}

// % nárůstu: priorita price_paid, jinak vysoutěženo + dodatky,
// vždy proti price_contracted.
function effGrowth(c) {
  const base = c.price_contracted;
  if (!base) return null;
  const l = linkOf(c);
  const current = c.price_paid != null
    ? c.price_paid
    : (l && l.amendments_total ? base + l.amendments_total : null);
  if (current == null) return null;
  return Math.round((current / base - 1) * 1000) / 10;
}

function compPasses(c) {
  // hledání zahrnuje i IČO vítěze — firmy se stejným názvem (Domistav HK
  // vs. Domistav CZ) tak lze odlišit jednoznačně zadáním IČO
  const q = $("c-q").value.trim().toLowerCase();
  if (q && !(c.title + " " + c.winner + " " + c.authority + " "
    + (c.winner_ico || "")).toLowerCase().includes(q)) return false;

  // datum zadání od–do (prázdné = bez omezení)
  const from = $("c-from").value, to = $("c-to").value;
  if (from && (c.awarded || "") < from) return false;
  if (to && (c.awarded || "") > to) return false;

  // relevance dtto Zakázky: odmítnuté a odhadem nerelevantní se skrývají,
  // filtr „jen odmítnuté 👎" je naopak zobrazí ke kontrole
  const irr = irrelevance(c);
  if ($("c-disliked").checked) return !!irr;
  if (irr) return false;

  if (c.loc_unknown) {
    if (!$("c-unknown").checked) return false;
  } else if (c.dist_km == null || c.dist_km > +$("c-dist").value) {
    return false;
  }

  // cenové rozpětí v mil. POČÍTÁ S CENOU VČETNĚ DODATKŮ; horní slider
  // na maximu = bez stropu; zakázky bez ceny se nezahazují (štítek)
  const ep = effPrice(c);
  if (ep != null) {
    const m = ep / 1e6;
    if (m < +$("c-min").value) return false;
    const max = +$("c-max").value;
    if (max < +$("c-max").max && m > max) return false;
  }
  return true;
}

function compRowHTML(c) {
  const l = linkOf(c);
  const g = effGrowth(c);
  const price = c.price_contracted != null
    ? `<span class="val">${fmtKc.format(c.price_contracted)}<small>${c.estimated ? "předpokládaná (odhad)" : "vysoutěžená"} Kč bez DPH</small></span>`
    : `<span class="val">—<small>cena neuvedena</small></span>`;
  const growth = g != null
    ? `<span class="tag growth ${g > 0 ? "up" : "down"}" title="Aktuální cena (uhrazeno, jinak vysoutěženo + dodatky) vs. vysoutěženo">${g > 0 ? "+" : ""}${g} %</span>`
    : "";
  // cenový řetězec: vysoutěženo → + dodatky → uhrazeno/aktuální
  const chainParts = [];
  if (l && l.amendments_count) {
    chainParts.push(
      `<a class="tag amend" href="${esc(l.url)}" target="_blank" rel="noopener"
        title="Dodatky ke smlouvě v Registru smluv — pozor, hodnota dodatku může být i nová celková cena">dodatky: ${l.amendments_count}×${l.amendments_total ? " (+" + fmtKc.format(l.amendments_total) + " Kč)" : ""}</a>`);
  }
  if (l && l.confidence === "low") {
    chainParts.push(
      `<a class="tag warn" href="${esc(l.url)}" target="_blank" rel="noopener"
        title="Párování na Registr smluv podle IČO a data — cena smlouvy neodpovídá přesně, ověřte ručně">⚠ ověřit párování</a>`);
  }
  const zp = (state.zpravy || {})[c.id];
  if (zp && zp.doc_url) {
    const zpParts = [];
    if (zp.vitez && !c.winner) zpParts.push(esc(zp.vitez));
    if (zp.cena) zpParts.push(fmtKc.format(zp.cena) + " Kč");
    chainParts.push(
      `<a class="tag amend" href="${esc(zp.doc_url)}" target="_blank" rel="noopener"
        title="Písemná zpráva zadavatele — vytěženo automaticky, orientační">zpráva zadavatele${zpParts.length ? ": " + zpParts.join(" · ") : ""}</a>`);
  }
  const current = c.price_paid != null
    ? `uhrazeno ${fmtKc.format(c.price_paid)} Kč`
    : (l && l.amendments_total && c.price_contracted != null
        ? `aktuálně ${fmtKc.format(effPrice(c))} Kč`
        : "");
  const paid = (current || chainParts.length || growth)
    ? `<span class="paid">${current} ${growth} ${chainParts.join(" ")}</span>`
    : "";
  const title = c.url
    ? `<a href="${c.url}" target="_blank" rel="noopener">${esc(c.title)}</a>`
    : esc(c.title);
  const irrBadge = $("c-disliked").checked
    ? `<span class="tag irr">${esc(irrelevance(c) || "")}</span>` : "";
  return `<li class="row" data-id="${esc(c.id)}">
    <div class="head">
      <h2>${title}</h2>
      <div class="auth">${esc(c.authority)}</div>
      <div class="winner">${c.winner
        ? "🏆 " + esc(c.winner) + (c.winner_ico ? ` <small>IČO ${esc(c.winner_ico)}</small>` : "")
        : "vítěz v datech neuveden"}</div>
      <div class="tags">
        <span class="tag ${c.kind === "VZ" ? "vz" : "vzmr"}">${c.kind}</span>
        ${c.dist_km != null ? `<span class="tag dist">~${c.dist_km} km</span>` : ""}
        ${c.loc_unknown ? '<span class="tag">poloha neurčena</span>' : ""}
        ${(c.cpv || []).slice(0, 1).map((x) => `<span class="tag">CPV ${esc(x)}</span>`).join("")}
        ${c.kw_match ? '<span class="tag kw">dle názvu</span>' : ""}
        ${c.estimated ? "" : pomerHTML(c.price_contracted, c.value, "vítěz")}
        ${irrBadge}
      </div>
      ${paid}
      ${biddersHTML(c)}
      ${prilohyHTML(c)}
    </div>
    ${price}
    <span class="due">${esc((c.awarded || "").split("-").reverse().join("."))}<small>zadáno</small></span>
    <button class="thumb${state.dislikes[c.id] ? " on" : ""}" title="Označit jako nerelevantní — promítne se i do Zakázek" aria-pressed="${!!state.dislikes[c.id]}">👎</button>
  </li>`;
}

function renderTopFirms(shown) {
  // agregace VÝHRADNĚ podle IČO — firmy se stejným názvem se nesmí slít
  // (Domistav HK vs. Domistav CZ); bez IČO je klíčem název
  const agg = new Map();
  let total = 0;
  for (const c of shown) {
    if (!c.winner) continue;
    const key = (c.winner_ico || "").split(";")[0].trim() || c.winner;
    const p = effPrice(c) || 0;   // cena včetně dodatků
    total += p;
    const a = agg.get(key) || { n: 0, sum: 0, name: c.winner,
                                ico: (c.winner_ico || "").split(";")[0] };
    a.n += 1;
    a.sum += p;
    agg.set(key, a);
  }
  const top = [...agg.values()].sort((a, b) => b.sum - a.sum).slice(0, 10);
  const maxSum = top.length ? top[0].sum : 1;
  // medián poměru vítězná cena / předpokládaná hodnota — odolný vůči
  // chybně zadaným hodnotám (řádové překlepy zadavatelů)
  const pomery = shown.filter((c) => !c.estimated)
    .map((c) => pomer(c.price_contracted, c.value)).filter((p) => p != null)
    .sort((a, b) => a - b);
  const median = pomery.length ? pomery[Math.floor(pomery.length / 2)] : null;
  $("c-top-total").textContent = (total
    ? `— celkový objem vyhraných zakázek v aktuálním filtru: ${fmtKc.format(total)} Kč bez DPH`
    : "") + (median != null
    ? ` · vítězná cena v mediánu ${median.toLocaleString("cs-CZ")} % předpokládané hodnoty (${pomery.length} zakázek)`
    : "");
  $("c-top-list").innerHTML = top.map((a, i) =>
    `<li data-filtr="${esc(a.ico || a.name)}" title="Kliknutím vyfiltrovat zakázky této firmy (dle IČO)">
      <span class="tf-name"><b>${i + 1}.</b> ${esc(a.name)}${a.ico ? ` <small>IČO ${esc(a.ico)}</small>` : ""}</span>
      <span class="tf-bar"><i style="width:${Math.max(2, Math.round(a.sum / maxSum * 100))}%"></i></span>
      <small>${a.n}× · ${fmtKc.format(a.sum)} Kč</small>
    </li>`
  ).join("");
  $("c-top").hidden = top.length === 0;
}

// klik na firmu vyfiltruje její zakázky PODLE IČO (jednoznačné i pro
// stejnojmenné firmy); druhý klik na tutéž firmu filtr zruší
document.addEventListener("click", (e) => {
  const li = e.target.closest("#c-top-list li[data-filtr]");
  if (!li) return;
  const q = $("c-q");
  q.value = q.value === li.dataset.filtr ? "" : li.dataset.filtr;
  renderComp();
  window.scrollTo({ top: 0, behavior: "smooth" });
});

function renderComp() {
  if (!$("comp-list")) return;
  dualSync($("c-min"), $("c-max"), $("c-fill"), null);
  $("c-dist-val").textContent = $("c-dist").value;
  $("c-min-val").textContent = $("c-min").value;
  $("c-max-val").textContent =
    +$("c-max").value >= +$("c-max").max ? "∞" : $("c-max").value;
  const shown = (state.comp || []).filter(compPasses);
  $("comp-list").innerHTML = shown.map(compRowHTML).join("");
  $("comp-empty").hidden = shown.length > 0;
  $("c-count").textContent = `${shown.length} z ${(state.comp || []).length}`;
  renderTopFirms(shown);
}

// AI výběr: aktivní zakázky s verdiktem „ano" (volitelně i „nejisto"),
// seřazené podle lhůty — stejné řádky a interakce jako záložka Zakázky
function renderAI() {
  if (!$("ai-list")) return;
  const withNejisto = $("a-nejisto").checked;
  const withNoDeadline = $("a-nodeadline").checked;
  const shown = state.tenders.filter((t) => {
    // pojistka: sledovanou ★ nesmí schovat ani automatický úklid torz
    // (auto_expired) — zmizí až po skutečné lhůtě či ukončení řízení
    if (state.watch.has(t.id) && (!t.expired || t.auto_expired)) return true;
    if (t.expired) return false;
    if (state.noInterest.has(t.id)) return false;   // 🚫 nemám zájem
    const v = (state.ai || {})[t.id];
    if (!v || !(v.verdikt === "ano"
      || (withNejisto && v.verdikt === "nejisto"))) return false;
    // bez lhůty = většinou zastaralé záznamy se špatným zatříděním
    // od zadavatele — standardně jen aktuálně soutěžené (lhůta běží)
    if (!withNoDeadline && !t.deadline) return false;
    return true;
  });
  $("ai-list").innerHTML = shown.map(rowHTML).join("");
  $("ai-empty").hidden = shown.length > 0
    || Object.keys(state.ai || {}).length > 0;
  $("a-count").textContent = Object.keys(state.ai || {}).length
    ? `${shown.length} vybraných`
    : "";
}

/* ── Moje účasti (pokyn 17. 11. 2026) ─────────────────────────────────────
   Sjednocení dvou zdrojů: automaticky z veřejných dat (data/ucasti.json —
   účastníci ISVZ a profilů dle IČO) + ruční 📨 „podal jsem nabídku"
   (syncDoc.ucast, jen prohlížeč/soukromý Gist). Ruční účast se dopáruje
   na výsledek podle id, jinak podle IČO zadavatele + názvu (tatáž
   zakázka z profilu × ISVZ má jiné id). */

const klic = (x) => (x.authority_ico || "") + "|" + norm(x.title);

function ucastiEntries() {
  const out = new Map();
  for (const u of Object.values(state.ucasti || {})) {
    out.set(u.id, { ...u, auto: true });
  }
  const dleKlice = new Map();
  const dleSlouc = new Map();
  for (const u of out.values()) {
    if (u.authority_ico) dleKlice.set(klic(u), u);
    for (const s of u.slouceno || []) dleSlouc.set(s, u);
  }
  for (const [id, e] of Object.entries(state.mojeRucne || {})) {
    const t = state.tenders.find((x) => x.id === id) || e.t || { title: "?" };
    let u = out.get(id) || dleSlouc.get(id) || (t.authority_ico && dleKlice.get(klic(t)));
    if (!u) {
      const c = (state.comp || []).find((x) => x.id === id
        || (t.authority_ico && x.authority_ico && klic(x) === klic(t)));
      const winIcos = c ? (c.winner_ico || "").split(";").map((s) => s.trim()) : [];
      u = {
        id, source: t.source || "", title: t.title, authority: t.authority,
        authority_ico: t.authority_ico, url: t.url, kind: t.kind,
        published: t.published, deadline: t.deadline, value: t.value,
        bidders: (c && c.bidders) || t.bidders || [], my: null,
        vysledek: !c ? "ceka" : winIcos.includes(FIRMA_ICO) ? "vyhra" : "prohra",
        winner: c ? c.winner : "", winner_ico: c ? c.winner_ico : "",
        price_contracted: c && !c.estimated ? c.price_contracted : null,
        awarded: c ? c.awarded : "",
      };
      out.set(id, u);
    }
    u.rucne = e;
  }
  return [...out.values()];
}

function ucastDatum(u) {
  return u.awarded || (u.deadline || "").slice(0, 10) || u.published || "";
}

function ucastPasses(u) {
  const q = $("u-q").value.trim().toLowerCase();
  if (q && !(u.title + " " + u.authority + " " + (u.winner || ""))
    .toLowerCase().includes(q)) return false;
  const v = $("u-vysledek").value;
  if (v && u.vysledek !== v) return false;
  const od = $("u-from").value;
  if (od && ucastDatum(u) < od) return false;
  return true;
}

function ucastRowHTML(u) {
  const nase = (u.my && u.my.cena != null) ? u.my.cena
    : (u.rucne && u.rucne.cena != null ? u.rucne.cena : null);
  const vitezCena = u.winner_cena ?? u.price_contracted;
  const dn = daysTo(u.deadline);
  let stav;
  if (u.vysledek === "vyhra") {
    stav = `<div class="vysl vyhra">🏆 Vyhráno${u.price_contracted ? ` — smlouva <b>${fmtKc.format(u.price_contracted)} Kč</b> bez DPH` : ""}</div>`;
  } else if (u.vysledek === "prohra") {
    const rozdil = nase && vitezCena
      ? ` <small>(naše nabídka ${nase > vitezCena ? "+" : ""}${Math.round((nase / vitezCena - 1) * 1000) / 10} % vs. vítěz)</small>` : "";
    stav = `<div class="vysl prohra">Nevyhráno${u.my && u.my.vyloucen ? " (vyloučeni)" : ""} — vítěz ${esc(u.winner || "?")}${u.winner_ico ? ` <small>IČO ${esc(u.winner_ico)}</small>` : ""}${vitezCena ? ` za <b>${fmtKc.format(vitezCena)} Kč</b>` : ""}${rozdil}</div>`;
  } else if (dn != null && dn >= 0) {
    stav = `<div class="vysl ceka">⏳ Lhůta běží — podání do ${esc(fmtDate(u.deadline))}</div>`;
  } else {
    stav = `<div class="vysl ceka">⌛ Výsledek zatím nezveřejněn <small>(ISVZ jej doplní zpětně)</small></div>`;
  }
  const pocet = (u.bidders || []).length;
  // pořadí jen u víc účastníků — ISVZ občas uvádí nesmysl (4. z 1)
  const sPoradim = (u.bidders || []).filter((b) => b.poradi != null).length >= 2;
  // bez pořadí od zadavatele: naše pořadí dle ceny mezi hodnocenými
  const hodn = (u.bidders || []).filter((b) => b.cena != null && !b.vyloucen && !b.odstoupil);
  const dleCeny = nase != null && hodn.length > 1
    ? hodn.filter((b) => b.cena < nase - 0.5).length + 1 : null;
  const poradi = u.my && u.my.poradi != null && pocet > 1 && sPoradim
    ? `<span class="tag">pořadí ${u.my.poradi} z ${pocet}</span>`
    : dleCeny ? `<span class="tag" title="Pořadí podle nabídkové ceny mezi hodnocenými nabídkami (zadavatel mohl hodnotit i jiná kritéria)">${dleCeny}. nejnižší cena z ${hodn.length}</span>`
    : (pocet > 1 ? `<span class="tag">${pocet} účastníků</span>` : "");
  const puvod = u.rucne
    ? '<span class="tag rucne" title="Označeno tlačítkem 📨 — uloženo jen v prohlížeči/soukromém Gistu">📨 označeno ručně</span>' : "";
  const verejne = u.auto
    ?'<span class="tag rucne" title="Účast dohledána ve veřejných datech (ISVZ / profil zadavatele) dle IČO">z veřejných dat</span>' : "";
  const title = u.url
    ? `<a href="${esc(u.url)}" target="_blank" rel="noopener">${esc(u.title)}</a>` : esc(u.title);
  const val = u.value != null
    ? `<span class="val">${fmtKc.format(u.value)}<small>předpokl. Kč bez DPH</small></span>`
    : `<span class="val">—<small>hodnota neuvedena</small></span>`;
  const d = ucastDatum(u);
  return `<li class="row" data-id="${esc(u.id)}">
    <div class="head">
      <h2>${title}</h2>
      <div class="auth">${esc(u.authority)}</div>
      ${stav}
      <div class="tags">
        ${u.kind ? `<span class="tag ${u.kind === "VZ" ? "vz" : "vzmr"}">${esc(u.kind)}</span>` : ""}
        ${poradi}${puvod}${verejne}
        ${u.vysledek !== "ceka" ? pomerHTML(vitezCena, u.value, u.vysledek === "vyhra" ? "naše smlouva" : "vítěz") : ""}
        ${u.vysledek !== "vyhra" ? pomerHTML(nase, u.value, "naše nabídka") : ""}
      </div>
      ${nase != null ? `<div class="zd">naše nabídka: <b>${fmtKc.format(nase)} Kč</b> bez DPH</div>` : ""}
      ${biddersHTML(u, (u.bidders || []).length > 1, nase)}
      ${prilohyHTML(u)}
    </div>
    ${val}
    <span class="due${u.vysledek === "ceka" && dn != null && dn >= 0 ? "" : " gone"}">${esc(d.split("-").reverse().join("."))}<small>${u.awarded ? "zadáno" : "lhůta"}</small></span>
    <span class="acts"><button class="podano${u.rucne ? " on" : ""}" title="${u.rucne ? "Zrušit ruční označení účasti" : "Označit ručně a zadat naši nabídkovou cenu"}" aria-pressed="${!!u.rucne}">📨</button></span>
  </li>`;
}

function renderUcasti() {
  if (!$("ucasti-list")) return;
  const all = ucastiEntries();
  const shown = all.filter(ucastPasses)
    .sort((a, b) => ucastDatum(b).localeCompare(ucastDatum(a)));
  $("ucasti-list").innerHTML = shown.map(ucastRowHTML).join("");
  $("ucasti-empty").hidden = shown.length > 0;
  $("u-count").textContent = `${shown.length} z ${all.length}`;
  $("u-tabcount").textContent = all.length ? `(${all.length})` : "";
  const vyhry = all.filter((u) => u.vysledek === "vyhra");
  const prohry = all.filter((u) => u.vysledek === "prohra");
  $("us-total").textContent = all.length;
  $("us-vyhra").textContent = vyhry.length;
  $("us-rate").textContent = vyhry.length + prohry.length
    ? Math.round(vyhry.length / (vyhry.length + prohry.length) * 100) + " %" : "–";
  const objem = vyhry.reduce((s, u) => s + (u.price_contracted || 0), 0);
  $("us-objem").textContent = objem
    ? (Math.round(objem / 1e5) / 10).toLocaleString("cs-CZ") : "–";
  $("us-ceka").textContent = all.filter((u) => u.vysledek === "ceka").length;
  $("us-stat-vyhra").classList.toggle("on", $("u-vysledek").value === "vyhra");
  $("us-stat-ceka").classList.toggle("on", $("u-vysledek").value === "ceka");
}

// 📨 ruční účast: zapnutí se ptá na naši nabídkovou cenu (nepovinná)
document.addEventListener("click", (e) => {
  const btn = e.target.closest(".podano");
  if (!btn) return;
  const id = btn.closest(".row").dataset.id;
  const now = Date.now();
  const cur = syncDoc.ucast[id];
  if (cur && cur.on) {
    syncDoc.ucast[id] = { ...cur, ts: now, on: false };   // historie zůstává
  } else {
    const vstup = prompt("Podali jste nabídku. Vaše nabídková cena bez DPH v Kč "
      + "(nepovinné — zůstane jen ve vašem prohlížeči / soukromém Gistu):", "");
    if (vstup === null) return;                            // zrušeno
    const cena = parseFloat(vstup.replace(/\s|Kč/g, "").replace(",", "."));
    const t = state.tenders.find((x) => x.id === id)
      || (state.ucasti || {})[id] || (state.comp || []).find((x) => x.id === id)
      || {};
    syncDoc.ucast[id] = {
      ts: now, on: true, cena: Number.isFinite(cena) ? cena : null,
      // otisk pro případ, že zakázka z dat zmizí (retence, sloučení)
      t: { title: t.title, authority: t.authority,
           authority_ico: t.authority_ico, url: t.url, kind: t.kind,
           deadline: t.deadline, published: t.published, value: t.value,
           source: t.source },
    };
  }
  persistDoc();
  deriveFromDoc();
  renderAll();
});

function switchTab(name) {
  for (const p of ["tenders", "ai", "comp", "ucasti"]) {
    $("panel-" + p).hidden = p !== name;
    $("tab-" + p).classList.toggle("on", p === name);
    $("tab-" + p).setAttribute("aria-selected", String(p === name));
  }
}
$("tab-tenders").addEventListener("click", () => switchTab("tenders"));
$("tab-ai").addEventListener("click", () => switchTab("ai"));
$("tab-comp").addEventListener("click", () => switchTab("comp"));
$("tab-ucasti").addEventListener("click", () => switchTab("ucasti"));
["u-q", "u-vysledek", "u-from"].forEach((id) =>
  $(id).addEventListener("input", renderUcasti));
$("us-stat-vyhra").addEventListener("click", () => {
  $("u-vysledek").value = $("u-vysledek").value === "vyhra" ? "" : "vyhra";
  renderUcasti();
});
$("us-stat-ceka").addEventListener("click", () => {
  $("u-vysledek").value = $("u-vysledek").value === "ceka" ? "" : "ceka";
  renderUcasti();
});
$("a-nejisto").addEventListener("input", renderAI);
$("a-nodeadline").addEventListener("input", renderAI);
$("c-min").addEventListener("input", (e) =>
  dualSync($("c-min"), $("c-max"), $("c-fill"), e.target));
$("c-max").addEventListener("input", (e) =>
  dualSync($("c-min"), $("c-max"), $("c-fill"), e.target));
["c-q", "c-dist", "c-min", "c-max", "c-unknown", "c-disliked", "c-from",
 "c-to"].forEach((id) => $(id).addEventListener("input", renderComp));

/* ── klikací statistiky: rychlé filtry (pokyn 29. 7. 2026) ── */
$("stat-new").addEventListener("click", () => {
  state.quickNew = !state.quickNew;
  render();
});
$("stat-watch").addEventListener("click", () => {
  $("f-watch").checked = !$("f-watch").checked;
  render();
});
$("stat-changed").addEventListener("click", () => {
  $("f-changed").checked = !$("f-changed").checked;
  render();
});
$("stat-hidden").addEventListener("click", () => {
  $("f-disliked").checked = !$("f-disliked").checked;
  render();
});

document.addEventListener("click", (e) => {
  const star = e.target.closest(".star");
  const thumb = e.target.closest(".thumb");
  const noz = e.target.closest(".nozajem");
  if (!star && !thumb && !noz) return;
  const row = (star || thumb || noz).closest(".row");
  const id = row.dataset.id;
  if (star) {
    state.watch.has(id) ? state.watch.delete(id) : state.watch.add(id);
    saveWatch();
  } else if (noz) {
    state.noInterest.has(id)
      ? state.noInterest.delete(id) : state.noInterest.add(id);
    saveNoInterest();
  } else {
    if (state.dislikes[id]) {
      delete state.dislikes[id];
    } else {
      const t = state.tenders.find((x) => x.id === id)
        || (state.comp || []).find((x) => x.id === id);
      if (t) state.dislikes[id] = fingerprint(t);
    }
    saveDislikes();
    buildModel();
  }
  render();
  renderAI();
  renderComp();
});

// clamp dvojitých sliderů PŘED renderem (tažený jezdec se zastaví o druhý)
$("t-min").addEventListener("input", (e) =>
  dualSync($("t-min"), $("t-max"), $("t-fill"), e.target));
$("t-max").addEventListener("input", (e) =>
  dualSync($("t-min"), $("t-max"), $("t-fill"), e.target));
["f-q", "f-kind", "t-dist", "t-min", "t-max", "t-unknown", "f-active",
 "f-watch", "f-changed", "f-disliked", "f-ai"].forEach((id) =>
  $(id).addEventListener("input", render));

/* ── dialog synchronizace ── */
$("sync-btn").addEventListener("click", () => {
  const cfg = JSON.parse(localStorage.getItem(LS_SYNC) || "null");
  $("sync-token").value = "";
  $("sync-info").textContent = cfg
    ? "Připojeno (gist " + (cfg.gistId || "se vytvoří") + ")."
    : "Nepřipojeno — ★/👎 zůstávají jen v tomto prohlížeči.";
  $("sync-dlg").showModal();
});
$("sync-save").addEventListener("click", (e) => {
  e.preventDefault();
  const token = $("sync-token").value.trim();
  if (token) {
    localStorage.setItem(LS_SYNC, JSON.stringify({ token, gistId: "" }));
    setSyncStatus("připojuji…");
    syncPull();
  }
  $("sync-dlg").close();
});
$("sync-off").addEventListener("click", (e) => {
  e.preventDefault();
  localStorage.removeItem(LS_SYNC);
  setSyncStatus("");
  $("sync-dlg").close();
});
$("sync-close").addEventListener("click", (e) => {
  e.preventDefault();
  $("sync-dlg").close();
});

deriveFromDoc();
setSyncStatus("");
load().then(syncPull);
