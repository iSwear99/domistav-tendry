"""Doplnění lhůt z veřejných detailů zakázek na profilech zadavatelů.

Pokyn 6. 12. 2026: minimalizovat „lhůta neuvedena". XML profilů
(XMLdataVZ) lhůtu často nenese (zadavatel element `lhuta` nevyplní),
HTML detail zakázky na téže platformě ji ale zobrazuje:

- E-ZAK nové generace (e-zakazky.cz, sluzby.e-zakazky.cz):
  `…/profil-zadavatele/<uuid>/zakazka/<kód>` — řádky tabulky
  „Konec lhůty pro podání nabídek", „Datum uveřejnění na profilu",
  „Status" (ověřeno 6. 12. 2026),
- PVU (vhodne-uverejneni.cz/zakazka/<slug>): „Datum ukončení příjmu
  nabídek" bývá prázdné, lhůta je v textu popisu („Lhůta pro podání
  nabídek: do 3.12.2026 do 11:00 hodin"),
- klasický E-ZAK (contract_display_N.html): „Nabídku podat do".

Pravidla:
- Jen AKTIVNÍ záznamy bez lhůty; doplňují se POUZE chybějící pole
  (lhůta, datum uveřejnění), nic se nepřepisuje.
- Stav se mění jen na výslovný údaj zdroje („zakázka ukončena",
  „zrušena", „zadána") — „neukončena" i chybějící údaj = bez verdiktu.
- Síťová chyba = žádná změna. NEN/VVZ (SPA) a Tender arena (Cloudflare)
  se nečtou — ochrany se neobcházejí.
- Kontrola nejvýš 1× za 2 dny na záznam (příznak `lhuta_kontrola`),
  strop MAX_PER_RUN detailů za běh.
"""
from __future__ import annotations

import datetime as dt
import html
import re
import urllib.request

import config

MAX_PER_RUN = 60
RETRY_DAYS = 2

_SKIP_HOSTS = ("nen.nipez.cz", "vvz.nipez.cz", "tenderarena.cz",
               "profilyzadavatelu.cz")
_EZAK_UUID_RE = re.compile(
    r"(?i)(?:profil-zadavatele/|IDZ=)([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}"
    r"-[0-9a-f]{4}-[0-9a-f]{12})")
_KOD_RE = re.compile(r":(P\d{2}V\d{8})$")
_DETAIL_RE = re.compile(
    r"(?i)(e-zakazky\.cz/profil-zadavatele/[^/]+/zakazka/"
    r"|vhodne-uverejneni\.cz/zakazka/|contract_display_\d+\.html)")

# klíče řádků detailu (bez diakritiky, malá písmena) — pořadí = priorita
_KLIC_LHUTA = ("konec lhuty pro podani nabidek", "lhuta pro podani nabidek",
               "datum ukonceni prijmu nabidek", "nabidku podat do",
               "lhuta pro doruceni nabidek")
_KLIC_UVEREJNENO = ("datum uverejneni na profilu", "datum uverejneni",
                    "datum zahajeni zadavaciho rizeni", "datum zahajeni")
_KLIC_STAV = ("status", "stav")
# lhůta v souvislém textu (popis PVU, výzva)
_TEXT_LHUTA_RE = re.compile(
    r"lhut\w*\s+(?:pro\s+)?(?:podani|doruceni|predlozeni)\s+nabid\w*"
    r"[^0-9]{0,40}?(\d{1,2})\.\s?(\d{1,2})\.\s?(\d{4})"
    r"(?:\D{0,15}?(\d{1,2})[:.](\d{2}))?")
_DATUM_RE = re.compile(
    r"(\d{1,2})\.\s?(\d{1,2})\.\s?(\d{4})(?:\D{0,6}?(\d{1,2})[:.](\d{2}))?")


def _norm(s: str) -> str:
    import unicodedata
    s = unicodedata.normalize("NFKD", s or "")
    s = "".join(c for c in s if not unicodedata.combining(c)).lower()
    return " ".join(s.replace(":", " ").split())


def _iso(m: re.Match) -> str:
    d, mo, y, h, mi = m.groups()
    try:
        dt.date(int(y), int(mo), int(d))
    except ValueError:
        return ""
    out = f"{int(y):04d}-{int(mo):02d}-{int(d):02d}"
    if h is not None and mi is not None and int(h) < 24 and int(mi) < 60:
        out += f"T{int(h):02d}:{int(mi):02d}:00"
    return out


def detail_url(t: dict) -> str:
    """Odkaz na veřejný detail zakázky, nebo "" (nelze sestavit/nečte se)."""
    url = t.get("url") or ""
    if any(h in url for h in _SKIP_HOSTS):
        return ""
    if _DETAIL_RE.search(url):
        return url
    m, k = _EZAK_UUID_RE.search(url), _KOD_RE.search(t.get("id") or "")
    if m and k and "e-zakazky.cz" in url.lower():
        return (f"https://www.e-zakazky.cz/profil-zadavatele/{m.group(1)}"
                f"/zakazka/{k.group(1)}")
    return ""


def _get(url: str) -> str:
    req = urllib.request.Request(url, headers={"User-Agent": config.USER_AGENT})
    with urllib.request.urlopen(req, timeout=40) as r:
        return r.read().decode("utf-8", "replace")


def vytez(page: str, published: str = "") -> dict:
    """{deadline, published, stav} z HTML detailu (chybějící klíče = nic)."""
    page = html.unescape(page)
    radky: dict[str, str] = {}
    vzory = (r"<th[^>]*>(.*?)</th>\s*<td[^>]*>(.*?)</td>",       # tabulky
             r"([^<>]{3,80}?):\s*(?:</[^>]+>\s*)?<b>(.*?)</b>")  # E-ZAK klasik
    for vzor in vzory:
        for k, v in re.findall(vzor, page, re.S):
            k = _norm(re.sub(r"<[^>]+>", " ", k))
            v = " ".join(re.sub(r"<[^>]+>", " ", v).split())
            if k and k not in radky:
                radky[k] = v
    out: dict = {}
    for k in _KLIC_UVEREJNENO:
        m = _DATUM_RE.search(radky.get(k, ""))
        if m and _iso(m):
            out["published"] = _iso(m)[:10]
            break
    for k in _KLIC_LHUTA:
        m = _DATUM_RE.search(radky.get(k, ""))
        if m and _iso(m):
            out["deadline"] = _iso(m)
            break
    if "deadline" not in out:
        text = _norm(re.sub(r"<[^>]+>", " ", re.sub(
            r"(?is)<(script|style).*?</\1>", " ", page)))
        m = _TEXT_LHUTA_RE.search(text)
        if m and _iso(m):
            out["deadline"] = _iso(m)
    # věrohodnost: lhůta nesmí předcházet uveřejnění a být dál než 1 rok
    zac = out.get("published") or published
    if out.get("deadline") and zac:
        try:
            od = dt.date.fromisoformat(zac[:10])
            do = dt.date.fromisoformat(out["deadline"][:10])
            if not (od <= do <= od + dt.timedelta(days=366)):
                out.pop("deadline")
        except ValueError:
            out.pop("deadline")
    for k in _KLIC_STAV:
        s = _norm(radky.get(k, ""))
        if not s or "neukonc" in s:
            continue
        if "zrus" in s:
            out["stav"] = "zrušeno (detail profilu)"
        elif "ukonc" in s or "zadan" in s or "dokonc" in s:
            out["stav"] = "ukončeno (detail profilu)"
        break
    return out


def doplnit(result: list[dict], errors: list[str], mark_expired) -> None:
    """mark_expired = main._mark_expired (předává se — main běží jako
    __main__, import by ho načetl podruhé)."""
    today = dt.date.today()
    cands = []
    for t in result:
        if t.get("expired") or t.get("deadline"):
            continue
        last = t.get("lhuta_kontrola") or ""
        if last and (today - dt.date.fromisoformat(last)).days < RETRY_DAYS:
            continue
        u = detail_url(t)
        if u:
            cands.append((t, u))
    stats = {"zkontrolovano": 0, "lhuta": 0, "uverejneno": 0, "ukonceno": 0}
    chyb = 0
    for t, u in cands[:MAX_PER_RUN]:
        try:
            d = vytez(_get(u), t.get("published") or "")
        except Exception:  # noqa: BLE001
            chyb += 1                 # bez verdiktu — nic se nemění
            continue
        stats["zkontrolovano"] += 1
        t["lhuta_kontrola"] = today.isoformat()
        if d.get("deadline"):
            t["deadline"] = d["deadline"]
            stats["lhuta"] += 1
        if d.get("published") and not t.get("published"):
            t["published"] = d["published"]
            stats["uverejneno"] += 1
        if d.get("stav"):             # výslovný verdikt zdroje
            t["state"] = d["stav"]
            stats["ukonceno"] += 1
        if u != t.get("url"):         # proklik rovnou na detail
            t.setdefault("profile_url", t.get("url"))
            t["url"] = u
        mark_expired(t, today.isoformat())
    print(f"lhůty z detailů: kandidátů {len(cands)}, {stats}, chyb {chyb}")
    if chyb and chyb == len(cands[:MAX_PER_RUN]) and chyb >= 5:
        errors.append(f"lhůty z detailů profilů: všech {chyb} požadavků "
                      "selhalo (výpadek sítě/platformy?)")
