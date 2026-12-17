# DOMISTAV Tendry — monitoring veřejných zakázek

Interní nástroj DOMISTAV HK s.r.o. pro sledování veřejných zakázek na stavební práce.
Náhrada za ukončenou službu tendry.cz. Pracuje **výhradně s veřejnými daty** —
neobsahuje žádná firemní data, proto smí běžet v public GitHub repozitáři.

## Architektura (závazná)

- **Bez serveru.** GitHub Actions (cron 1× denně) spouští Python scraper,
  výsledné JSON commitne do `docs/data/`. Frontend = statický web na GitHub Pages
  (vanilla JS/HTML/CSS, žádné build frameworky — stejný princip jako domistav-app).
  **Runner je self-hosted na PC uživatele** (`domistav-pc`, autostart po
  přihlášení ze složky Po spuštění): isvz.nipez.cz blokuje mimoevropské IP,
  GitHub-hosted runnery (USA) se k němu nepřipojí. Při vypnutém PC běh čeká
  ve frontě (≤24 h); výpadek zdroje kryje retence záznamů v `main.py`.
- **Watchlist a poznámky** ukládá frontend pouze do `localStorage` prohlížeče.
  Nikdy neposílat žádná uživatelská data na server.
- Python: pouze stdlib + `requests`. Žádné těžké závislosti.

## Parametry filtrace (v1 — schváleno zadavatelem)

| Parametr | Hodnota |
|---|---|
| Region | **Okruh 50 km od Hradce Králové** (geo.py, haversine). NUTS (CZ052/053/020/051/063) slouží jen jako hrubý předfiltr. Poloha se určuje: 1) obec z místa plnění dle `scraper/obce.csv`, 2) obec ze jména MUNICIPÁLNÍHO zadavatele („Město/Obec/statutární město/městská část/městský obvod X" — jiná jména se nezkouší; shoda musí pokrýt celé jméno, u části/obvodu nejdelší prefix = mateřské město; před názvem zakázky, protože fuzzy shoda v titulu umí lhát — případ „potok Vrutici" 19. 10. 2026), 3) obec z názvu zakázky, 4) sídlo okresu z NUTS4, 5) obec ze sídla zadavatele (`authority_seat`), 6) sídlo zadavatele u profilových VZMR z configu — nikdy pro agenturní profily s `"multi": True` (zadavatel i poloha se čtou z detailu každé zakázky; multi profil nedostává ani benevolenci obor/NUTS). Nad 50 km se zahazuje — a tento během vyřazená id nesmí oživit retence; dřívější `loc_unknown` záznamy archivu se při přenosu doměřují (geo.relocate_unknown). Neurčitelná poloha se ponechává s příznakem `loc_unknown` a štítkem v UI. |
| CPV | 45* (stavební práce) — prefix match na hlavní i doplňkové CPV |
| Klíčová slova | Záchytná síť vedle CPV: názvy s pozitivním výrazem (rekonstrukce, modernizace, zateplení, výstavba, stavební úpravy, snížení energetické náročnosti…) projdou i bez CPV 45, pokud neobsahují negativní výraz (projektová dokumentace, dozor, software, vozidla…). Seznamy v `config.py`, porovnání bez diakritiky, příznak `kw_match` + štítek „dle názvu" v UI. CPV 45 negativní slova NEpřebíjí. |
| Min. předpokládaná hodnota | 2 000 000 Kč bez DPH; zakázky **bez uvedené hodnoty ponechat** a označit příznakem `no_value` |
| VZMR | ANO — z XML profilů zadavatelů (města + kraje v HK/Pce regionu), viz `scraper/config.py` |
| Notifikace | v1 pouze dashboard (e-mail až v2) |

## Datové zdroje (vše bezplatné, veřejné)

1. **ISVZ Open Data** — https://isvz.nipez.cz/opendata — primární zdroj.
   Od 2/2024 JSON exporty z Registru veřejných zakázek (agreguje VVZ, NEN,
   Tender arenu, TENDERMARKET). Dokumentace struktury je publikována na ISVZ
   v sekci nápovědy („Nová Open Data – dokumentace JSON").
2. **Profily zadavatelů** — strojově čitelné XML dle vyhlášky č. 168/2016 Sb.
   Endpoint: `{URL profilu}/XMLdataVZ?od=...&do=...`. Zdroj VZMR.
   **2b. PVU RSS** (`vhodne-uverejneni.cz/rss/zakazky`, ověřeno 2026-07-29):
   čerstvé zakázky celé ČR (~25 položek/den, okno ~24 h) od zadavatelů
   MIMO konfigurované profily (církve, spolky, dotovaní zadavatelé) —
   zaceluje díru běžícího měsíce, než vyjde měsíční ISVZ export. Modul
   `fetch_pvu.py`: RSS → detail (IČO, profil, sídlo) → XMLdataVZ profilu.
   PVU záznamy NEdostávají profilovou benevolenci filtrů (celostátní,
   víceoborové) a jednou zachycené se přenášejí z předchozího snapshotu
   VŽDY (RSS je pomíjivé). Co RSS přeteče, dožene ISVZ export zpětně.
   **2c. Týdenní sken profilů v okruhu** (`fetch_profily_sken.py`,
   pokyn 19. 10. 2026): VZMR NEkonfigurovaných zadavatelů mimo systémy
   agregované v ISVZ (E-ZAK, Gordion, e-zakazky…). Katalog ~550 profilů
   se buduje automaticky z archivu (authority_profile záznamů ≤50 km,
   bez NEN a konfigurovaných) a roste sám; celostátní zadavatelé (ŘSD,
   Správa železnic, Lesy ČR, Povodí, cizí kraje, ministerstva… —
   _CELOSTATNI_VZORY) se vylučují, jinak zaplaví výběr VZMR z celé ČR
   s neurčenou polohou. Workflow update-profily-sken:
   DENNÍ cron + hlídka „max 1× za ≥6 dní" (docs/data/sken_meta.json) —
   díky frontě a runneru startujícímu s přihlášením běží sken okamžikem
   prvního zapnutí PC v týdnu. Záznamy `profil:sken-<ičo>` benevolenci
   nedostávají (jako PVU). Spouští se přes main.py s env SKEN_PROFILU=1.
3. **NEN detaily** — dvě cesty:
   **3a. Vložená data NEN (aktivní od 19. 10. 2026):** detail
   nen.nipez.cz nese server-rendered JSON — `_nen_enrich_details`
   v main.py doplňuje aktivním záznamům CHYBĚJÍCÍ pole: místo plnění
   (zpřesňuje geo), popis předmětu (`predmet` — podklad AI filtru),
   CPV (bez kontrolní číslice), lhůtu, hodnotu; strop 40 detailů/běh,
   jednou obohacený záznam se znovu nestahuje (příznak `nen_detail`),
   nikdy nepřepisuje existující hodnoty. POZOR: 8–9/2026 NEN data
   nevkládal (404 + SPA skořápka) — kód výpadek přežije (None = žádná
   změna), ale s možností recidivy počítat.
   **3b. NEN veřejné API (formální, nezřízeno):** certifikátová
   autentizace, žádost přes service desk https://sd.nipez.cz/nen
   (komerční certifikát → referenční prostředí → produkce; veřejná
   dokumentace na podpora.nipez.cz pokrývá jen e-katalogy, rozhraní
   pro čtení VZ se žádá individuálně — Swagger nen-ws.nipez.cz/PS01r/
   swagger vyžaduje schválený přístup). Modul `fetch_nen.py` je
   připravená kostra; secrets NEN_CERT_PEM/NEN_KEY_PEM. Aktivovat má
   smysl, jen pokud 3a přestane stačit.
4. **Registr smluv** (zákon č. 340/2015 Sb.) — dodatky ke smlouvám
   a verifikace vysoutěžených cen pro záložku Konkurence. OVĚŘENO
   2026-07-28: měsíční dumpy `https://data.smlouvy.gov.cz/dump_RRRR_MM.xml`
   (XML bez komprese, ~110–150 MB, namespace ISRS/1.2; dump běžícího
   měsíce existuje a denně roste). Vazba dodatku: `navazanyZaznam` =
   idSmlouvy mateřské smlouvy. Modul `fetch_smlouvy.py`, workflow
   `update-smlouvy.yml` (denní cron + hlídka „max 1× za ≥6 dní"; hlídky
   vyžadují checkout `ref: main`, jinak po čekání ve frontě čtou starý
   stav; self-hosted).
   **Životní cyklus je PLNĚ AUTOMATICKÝ — žádný ruční krok:** prázdná
   Konkurence ⇒ klidný exit 0; naplněná Konkurence + prázdné
   smlouvy.json ⇒ běh sám provede backfill 13 měsíců; jinak přírůstkově
   aktuální + minulý měsíc. Toto chování při úpravách zachovat!
   Párování: IČO zadavatele + IČO vítěze + okno data uzavření
   (−30/+120 dní od zadání); shoda ceny ±15 % ⇒ „high", jinak „low";
   „high" se nikdy nesnižuje; u „low" smí smlouva vázat jen jednu
   zakázku. Surové dumpy se NIKDY necommitují.
   Výstup `docs/data/smlouvy.json`:
   `{"meta": {updated, months, linked, high, low, errors},
     "links": {<competition_id>: {contract_id, url, date, price,
     confidence, amendments: [{id, date, value, url}],
     amendments_count, amendments_total}}}`.
5. **AI filtr relevance** (Claude API, pokyn 29. 7. 2026) — denně po
   scraperu posoudí `fetch_ai.py` NOVÉ zakázky modelem `claude-opus-5`
   (structured output, prompt caching): verdikt ano/ne/nejisto + důvod
   → `docs/data/ai_filter.json`. UI „ne" pouze SKRÝVÁ (sledované ★
   nikdy; přepínač „vč. AI-vyřazených"), štítky s tooltipem důvodu.
   Vyžaduje GitHub secret `ANTHROPIC_API_KEY`; bez něj se krok tiše
   přeskočí (automatika nesmí spadnout). Profil firmy a dodatečná
   pravidla v `config.AI_PROFILE` / `AI_EXTRA`; strop `AI_MAX_PER_RUN`.
   SDK `anthropic` = druhá povolená výjimka ze stdlib (po pypdf).
6. (v2) TED API pro nadlimitní, e-mailový souhrn; obohacení lhůt
   VVZ záznamů (ISVZ open data u nich lhůty nenesou — viz níže).

## ⚠️ POVINNÉ ÚVODNÍ ÚKOLY — ✅ SPLNĚNO 28. 7. 2026 (kromě úkolu 4)

Stav: úkoly 1–3 a 5–8 hotové, v1 nasazena a ověřena (workflow běží na
self-hosted runneru, dashboard živý). Klíčové odchylky zjištěné z reality:
ISVZ exporty jsou měsíční ZIPy publikované ~1.–5. dne následujícího měsíce
(čerstvá data dodávají profily), mapování polí je přímo ve fetch_isvz.py,
`obce.csv` pokrývá celou ČR (nutné pro vylučování vzdálených zakázek;
geo.py navíc zvládá skloňované tvary a sídlo zadavatele), scraper běží na
stdlib urllib (requests má na PC uživatele rozbité TLS). Úkol 4 (NEN API)
zůstává otevřený — čeká na podání žádosti uživatelem; nasazení na něm
nezávisí. Původní znění úkolů níže ponecháno pro kontext:

Kód je napsán defenzivně s mapovacími konstantami, které NEBYLO možné
ověřit proti reálným datům z vývojového prostředí (portály blokují
automatizovaný přístup). Postupuj přesně v tomto pořadí:

1. **ISVZ Open Data:** otevři https://isvz.nipez.cz/opendata, zjisti
   přesné URL JSON exportů (kategorie „Veřejná zakázka") a stáhni vzorek
   + dokumentaci struktury. Podle reality uprav `ISVZ_DOWNLOAD_URLS`
   a celý `FIELD_MAP` v `scraper/config.py` (včetně nepotvrzených polí
   `place`, `site_visit`, `clarifications` — pokud v datech nejsou,
   ponech prázdné, frontend je skryje a změny pokryje diff). Současně
   ověř podmínky užití open dat a případné požadavky na hlavičky
   požadavků (User-Agent s kontaktem je přednastaven).
2. **Profily zadavatelů (VZMR):** a) doplň skutečné `profile_url`
   u 12 předvyplněných zadavatelů v `PROFILY_ZADAVATELU` (spolehlivě
   přes VVZ — „oznámení profilu zadavatele" dle IČO; IČO ověř přes ARES);
   b) rozšiř seznam o profily všech ORP + krajů v okruhu na platformách
   z `PLATFORMY_PROFILU` (PVU, E-ZAK, Tender arena, TENDERMARKET, NEN,
   EVEZA) včetně souřadnic sídla (`lat`/`lon`) kvůli geo filtru;
   c) na jednom reálném profilu ověř přesný formát parametrů `od`/`do`
   XML rozhraní dle vyhl. 168/2016 Sb. a případně uprav `fetch_profily.py`.
3. **Číselník obcí pro geo filtr:** vygeneruj `scraper/obce.csv`
   (`nazev;lat;lon`, UTF-8) z otevřených dat RÚIAN/ČÚZK pro obce krajů
   CZ052, CZ053, CZ020, CZ051, CZ063 a commitni jej. Bez něj běží jen
   aproximace přes sídla okresů. Ověř název pole místa plnění
   (`FIELD_MAP["place"]`).
4. **NEN API (obohacení detailů):** proveď uživatele podáním žádosti
   o přístup k veřejnému API NEN (referenční → produkční prostředí,
   klientský certifikát). Po obdržení dokumentace doplň `NEN_API_BASE`
   a endpointy/mapování ve `fetch_nen.py`. Certifikát + klíč VÝHRADNĚ
   jako GitHub Actions secrets `NEN_CERT_PEM` / `NEN_KEY_PEM` — nikdy
   do repozitáře. Modul je do té doby neaktivní; nasazení na něj NEČEKÁ.
5. **Logo a firemní barvy:** ✅ HOTOVO v přípravě — `docs/logo.png`
   (ořez, výška 160 px) i barvy nastaveny: bílá lišta, text #0d0d0d,
   firemní oranžová #f87840 extrahovaná z loga (řídí i akcent celé
   aplikace). Neměnit bez pokynu uživatele.
6. **Lokální test:** `pip install -r scraper/requirements.txt` a poté
   `python scraper/main.py --dry-run` → zkontroluj počty, chyby
   v meta výstupu, diakritiku a namátkově vzdálenosti (`dist_km`).
7. **Založ repo a nasaď** (kroky níže) a ručně spusť workflow.
8. Teprve po úspěšném prvním běhu workflow a vizuální kontrole
   dashboardu považuj v1 za hotovou.

## Firemní identita hlavičky

Hlavička načítá `docs/logo.png` (fallback: textové „DOMISTAV") s dovětkem
„TENDRY v1". Barvy hlavičky řídí CSS proměnné `--brand-bg`, `--brand-fg`,
`--brand-accent` v `docs/style.css` — po dodání loga uživatelem nastavit
podle firemních barev DOMISTAV (dominantní barvy extrahovat z loga,
závazné hex kódy od uživatele mají přednost). Logo NIKDY nestahovat
automatizovaně z webu třetí strany — soubor dodá uživatel.

## Nasazení (public repo `domistav-tendry`)

```
cd C:\Users\mates\Documents\domistav-tendry
git init -b main
git add .
git commit -m "v1: DOMISTAV Tendry"
gh repo create domistav-tendry --public --source . --push
```
(bez `gh` CLI: založit repo na github.com a `git remote add origin ...; git push -u origin main`)

Poté v nastavení repa:
- **Settings → Pages** → Source: „Deploy from a branch", branch `main`, složka `/docs`.
- **Settings → Actions → General** → Workflow permissions: „Read and write permissions"
  (workflow commituje data).
- Ručně spusť workflow **Update tender data** (Actions → Run workflow) a ověř,
  že proběhl a commitnul `docs/data/`.

## Doménová pravidla (převzatá zásada DOMISTAV)

- Data se **nemažou** — zakázky po lhůtě se označí `expired`, ale zůstávají
  v historii. Od 29. 7. 2026 platí **trvalá retence**: záznamy mimo
  aktuální stahovací okno se přenášejí z předchozího snapshotu (archiv
  jen roste; jednorázový backfill pokryl historii od 2025). Přenášený
  záznam bez lhůty i stavu se značí `expired` (živé VZ se v exportech
  objevují znovu). Python výjimka: `pypdf` v requirements
  (čtení PDF pro fetch_dokumenty.py) — jinak stále jen stdlib+requests.
- **Čtení dokumentů** (`fetch_dokumenty.py`, pokyn 29. 7. 2026): denně
  po scraperu stáhne až 30 zadávacích dokumentací aktivních zakázek
  a 30 písemných zpráv konkurence (XML profilů typ_dokumentu → URL;
  fallback odkazy z HTML detailu). Text z PDF/DOCX/ZIP, HEURISTICKÉ
  regexy těží místo/termín/hodnotu resp. vítěze/cenu → `dokumenty.json`
  {"zd": {id: {doc_url, misto, termin, hodnota}}, "zpravy": {id:
  {doc_url, vitez, cena}}}. Pojistky: jeden dokument smí patřit jen
  jedné zakázce; vítěz jen ve firemním tvaru; soubory se neukládají.
- **Mrtvé odkazy:** denní běh kontroluje URL aktivních zakázek; POUZE
  tvrdé HTTP 404/410 ve DVOU bězích po sobě ⇒ `expired` + `link_dead`
  (štítek „odkaz nedostupný"). NEN a VVZ se NEKONTROLUJÍ VŮBEC — od
  8/2026 vracejí HTTP 404 se SPA skořápkou i na živé detaily (dřív 200
  na vše); jejich stavový kód není verdikt a historické příznaky z nich
  se samoléčbou čistí. NEN „vložená data" (_nen_embedded) během
  výpadku 8–9/2026 nefungovala, od 10/2026 opět ano — kód oba stavy
  přežije (None = žádný verdikt/změna). Síťové chyby vyřadit nic
  nemohou — záměrně konzervativní.
- **★/👎 synchronizace:** volitelně přes PRIVÁTNÍ GitHub Gist uživatele
  (fine-grained PAT jen se scope gist, vkládá se na každém zařízení;
  dialog ⇅ v hlavičce). Sloučení dle časových značek, historie odznačení
  se drží. Do veřejného repozitáře se zájmy uživatele NIKDY nezapisují.
- **Deduplikace duplicit** (zpřesněno 2. 8. 2026): tatáž zakázka chodí
  z ISVZ i profilu zadavatele a v ISVZ i pod DVĚMA registrovými id
  (agregace NEN/VVZ/arény — jeden záznam úplný, druhý torzo). Slučuje se
  podle IČO + normalizovaného názvu, ale JEN při kompatibilní lhůtě
  (shodné datum, nebo jedna chybí) — řízení s různými lhůtami jsou
  zrušený a znovu vypsaný tendr a zůstávají oddělená (případ AGAPÉ).
  Přednost má záznam s VÍCE informacemi (lhůta a předpokládaná hodnota
  váží dvojnásob; při shodě ISVZ), chybějící pole se doplní z poraženého
  a URL profilu se zachová v `profile_url`. Sloučená id (žijí ve vítězi)
  ani id vyřazená geo filtrem nesmí trvalá retence oživit ze snapshotu.
  Bez IČO se dedup neprovádí (riziko falešné shody).
- **Commit dat VŽDY přes `scraper/commit_data.py`** (všechna workflow;
  incident 19. 10.–17. 11. 2026: konflikt „smazán × změněn" nechal
  v self-hosted pracovním adresáři viset rebase a 4 týdny se žádný PC
  běh neuložil). Krok `--uklid` hned po checkoutu ruší zaseknutý stav;
  commit položí soubory běhu CELÉ nad origin/main (nepřemaže souběžné
  commity jiných souborů). Při úklidu NIKDY `rebase --abort` po výpočtu
  dat — vrací pracovní adresář a tiše zahodí spočítaná data (proto
  v commitu jen `--quit`). **Od 6. 12. 2026 BEZ rebase -X theirs:**
  textové sloučení JSON polí souběžných běhů (2. 12. cloud × sken)
  zdvojilo ~550 řádků tenders.json. Do tenders.json se připojí jen
  zakázky, které souběžný běh nově přidal (nejsou ve společném základu);
  archivy ai_filter/ucasti doplní chybějící klíče. Pojistka
  `main._unikatni_id`: každé id v tenders.json nejvýš jednou.
- **Hlídači zdraví** (`_zdravi` v main.py) přidávají na začátek
  meta.errors (lišta webu) varování s akcí: neplatný AI klíč/došlý
  kredit, PC běh s ISVZ starší 10 dní (`meta.last_isvz`), sken profilů
  >14 dní, Registr smluv >21 dní. Cloudové běhy z lišty vynechávají
  očekávané chyby PVU (blokuje GitHub runnery).
- Scraper musí být **idempotentní**: opakované spuštění ve stejný den nesmí
  vytvořit duplicity (dedup podle stabilního ID zakázky, viz `main.py`).
- Při chybě jednoho zdroje pokračovat s ostatními a chybu zapsat do `meta.json`
  (frontend ji zobrazí) — nikdy nepřepsat platná data prázdným výstupem:
  pokud je výsledek podezřele malý (< 20 % předchozího počtu), workflow selže
  a data se nepřepíší.
- Žádné osobní údaje nad rámec zveřejněných dat zadavatelů.

## Struktura výstupních dat

`docs/data/tenders.json` — pole objektů:
```json
{
  "id": "stabilní ID (systémové číslo VZ / hash zdroj+číslo)",
  "source": "isvz | profil:<klíč zadavatele>",
  "title": "...", "authority": "...", "authority_ico": "...",
  "cpv": ["45..."], "nuts": ["CZ052"],
  "value": 12500000, "no_value": false,
  "published": "2026-07-27", "deadline": "2026-08-15T10:00:00",
  "url": "odkaz na detail (NEN/VVZ/profil)",
  "kind": "VZ | VZMR", "expired": false
}
```
Nová pole v1.1: `site_visit` (datum prohlídky místa plnění, je-li k dispozici),
`clarifications` (počet vysvětlení/doplnění ZD). Pole `changes` ve výstupu NENÍ
— historie změn je čistě klientská (viz níže).

**Detekce změn ZD — server, centrální archiv:** `main.py` při každém
denním běhu (8:00 Praha) porovná zakázky s předchozím `tenders.json`
v polích `TRACK_FIELDS` (lhůta, hodnota, prohlídka, vysvětlení ZD, název)
a rozdíly ukládá do samostatného `docs/data/changes.json`
(`{id: [{date, field, label, old, new}]}`, max. 20 záznamů/zakázku,
starší než 180 dní se mažou, záznamy zaniklých zakázek také). Archiv je
verzovaný v gitu ⇒ shodný a aktuální na všech zařízeních. Frontend jej
načítá a zobrazuje badge „změna ZD" (7 dní), filtr a rozklikávací
historii. Watchlist (★) zůstává výhradně v localStorage prohlížeče —
do repozitáře se NIKDY nezapisuje nic o zájmech uživatele.

**Plánování:** workflow má dva crony (6:00 a 7:00 UTC) a guard krok,
který pokračuje jen pokud je v Europe/Prague právě 8 h — běh je tak
v 8:00 celoročně bez ohledu na letní/zimní čas. Pozn.: GitHub plánované
workflow spouští best-effort, reálný start může být o minuty až desítky
minut opožděn.

`docs/data/meta.json`: `{"updated": ISO, "counts": {...}, "errors": [...]}`.

**Konkurence** (`docs/data/competition.json`): zadané zakázky v oboru
a okruhu, klouzavých 12 měsíců dle data uzavření smlouvy, BEZ cenového
stropu; pole `winner`, `winner_ico`, `awarded`, `price_contracted`
(+`estimated`), `price_paid`, `growth_pct`, `dist_km`. Archiv se slučuje
s předchozím během; mimo okno se maže (jediné povolené mazání).
Frontend počítá cenu vč. dodatků z Registru smluv (slidery, TOP firmy);
% nárůstu s prioritou: uhrazeno, jinak vysoutěženo + dodatky.

**Moje účasti** (`docs/data/ucasti.json`, pokyn 17. 11. 2026, modul
`scraper/ucasti.py`): řízení, kde je DOMISTAV mezi účastníky nebo
vítězi — VÝHRADNĚ dle IČO `config.FIRMA_ICO`, z veřejných dat (ISVZ
`ucastnici` se jménem, IČO, nabídkovou cenou bez DPH, pořadím a příznakem
vybrán; XML profilů `bidders`), celá ČR BEZ oborového/geo filtru,
trvalá retence (známý výsledek se nikdy nesníží na „ceka"). Výstup
`{"meta": {updated, count, vyhra, prohra, ceka}, "ucasti": {id: {…,
my: {cena, poradi, vyloucen}, bidders, vysledek, winner, winner_ico,
winner_cena, price_contracted, awarded}}}`. Historie jednorázově
`scraper/backfill_ucasti.py` (RVZ exporty existují od 10/2024, obsahují
ale i starší řízení — zpětně až 2014). Osoby, které podání provedly
(jména, e-maily v ISVZ), se NEČTOU. Ruční 📨 „podal jsem nabídku"
(+ naše cena) je zájem uživatele ⇒ jen `syncDoc.ucast` v prohlížeči /
soukromém Gistu, NIKDY do repozitáře; UI ho dopáruje na výsledek dle id,
jinak IČO zadavatele + názvu. Vedlejší oprava: vítěz v ISVZ výsledku
často odkazuje jen `identifikace` účastníka — `_ucastnici_map`
ji překládá (dříve 39 % Konkurence „vítěz neuveden"); `bidders` nyní
nesou i ISVZ záznamy (Konkurence ukazuje všechny nabídky).
Konkurence nese i `value` (předpokládaná hodnota) ⇒ UI ukazuje poměr
vítězné ceny k ní (tag + medián v TOP firmách; u odhadnutých cen ne).
**Doplněno 17. 11. 2026 večer:**
- Identita firmy i dle `config.FIRMA_NIPEZ_IDS`: NEN záznamy nesou
  v ISVZ místo IČO jen `nipez_id_subjektu` (bez toho unikala ~½ účastí,
  např. hospic Hořice). Jiné firmy NEN id → `nid` v bidders.
- Bidders: `odstoupil`, `duvod` (ISVZ `ucastnici_jimz_zanikla_ucast…`
  — typ je skoro vždy „Vyloučení", odstoupení se pozná z textu důvodu;
  `zpetvzeti_podani` = jen fakt, osoby se nečtou; XML profilů
  `ucastnik_odstoupil`, `duvod_vylouceni`).
- **Ceny ostatních nabídek z dokumentů** (`scraper/ucasti_ceny.py`, volá
  ho fetch_dokumenty.py): ISVZ i XML profilů ceny většinou NEMAJÍ, písemná
  zpráva (§ 217) / oznámení o výběru ano. Jen Moje účasti s výsledkem;
  XML profilu v okně řízení → účastníci + dokumenty → ceny ZNÁMÝCH
  účastníků z řádku se jménem/IČO; pojistky věrohodnosti, ověření vítěze
  proti smluvní ceně (s DPH ⇒ ÷1,21), min. 2 ceny, nic se nepřepisuje.
  `cena_zdroj: "dokument"`, `ceny_dok`, `ceny_kontrola` (retry 30 dní).
- **Duplicity** (pokyn: „žádné duplicity, ale nic nesmí chybět"):
  ucasti.extract_merged i main._dedup_competition slučují tutéž zakázku
  (ISVZ × profil, dvě RVZ id): IČO zadavatele + název shodný/useknutý
  (příp. podmnožina slov při shodné lhůtě) + žádný rozlišující údaj
  (různé lhůty, vítězové, smluvní ceny, data smluv). Skupina přijme člen
  jen když je kompatibilní se VŠEMI (žádné řetězení přes torzo). Údaje
  i účastníci se slučují (`slouc_bidders`), sloučená id v `slouceno`
  (UI podle nich dohledá vazbu Registru smluv a ruční 📨).

**Přílohy smluv / položkový rozpočet vítěze** (pokyn 17. 11. 2026,
fetch_smlouvy.py): `smlouvy.json → prilohy: {stránka smlouvy: [{nazev,
url, rozpocet?, rozpocet_strany?}]}`. Zdroje stránek: napárované vazby
(Konkurence + Moje účasti) a `registr_url` z ISVZ (odkaz_na_umisteni_
smlouvy). Přílohy z dumpu (`prilohy/priloha`), u starších vazeb ze
stránky smlouvy (strop SMLOUVY_MAX_STRANEK/běh). Rozpočet se pozná
z názvu souboru (rozpočet, výkaz, soupis, .xlsx…) nebo z TEXTU PDF
(záhlaví soupisu prací/výkazu výměr + měrné jednotky, strop
SMLOUVY_MAX_PDF/běh; skeny nelze posoudit). Soubory se NIKDY
neukládají — jen název a veřejný odkaz registru. Zadavatelé rozpočet
často nezveřejňují (obchodní tajemství) — chybějící příloha není chyba.

**„Lhůta neuvedena" — minimalizace (pokyn 6. 12. 2026):**
- `scraper/detail_lhuty.py` (volá main.py po NEN obohacení): aktivním
  záznamům bez lhůty čte VEŘEJNÝ HTML detail profilu — E-ZAK nové
  generace (`…/profil-zadavatele/<uuid>/zakazka/<kód>`, kód z id
  záznamu), PVU detail, klasický E-ZAK contract_display. Doplní jen
  chybějící lhůtu/datum uveřejnění; stav jen z výslovného údaje
  („ukončena/zrušena"); `lhuta_kontrola` = max 1× za 2 dny, strop 60.
  NEN/VVZ/Tender arena/profilyzadavatelu se nečtou (SPA, Cloudflare).
- fetch_isvz: datum uveřejnění bez data zahájení = nejstarší formulář
  VVZ „Zahájení" (jinak nejstarší formulář); záznam bez stavu a budoucí
  lhůty s formulářem „Výsledek"/„Změna závazku ze smlouvy" ⇒ stav
  „Dokončen/Zadán (výsledek ve VVZ)" (torza oznámení o výsledku se dřív
  tvářila jako aktivní).
- UI: bez lhůty se pod „lhůta neuvedena" ukazuje „vyhl. DD.MM.RRRR",
  nad 60 dní tlumeně s počtem dní (pravděpodobně po lhůtě).
- Pozn.: NEN detaily od 12/2026 opět nevkládají data (404 + SPA) —
  NEN záznamy bez lhůty do obnovy zůstávají.

**Známé omezení lhůt:** záznamy ze zdroje VVZ nemají v ISVZ open datech
lhůty, stav ani odkaz (ověřeno na dokumentaci 2.9.0 i datech — pole jsou
null, historie_lhut prázdná). Lhůty se dotahují z profilů zadavatelů
při dedupu a z historie_lhut; proklik má řetěz fallbacků (odkaz na
profil → NEN detail z NEN id → adresa profilu zadavatele → profil dle
IČO z konfigurace i z jiných záznamů v běhu). Zbylé VVZ záznamy bez
lhůty nesou v UI štítek „lhůta neuvedena"; plné doplnění vyžaduje
VVZ API (v2 — vvz.nipez.cz je SPA, veřejné API nebylo dosud ověřeno).

## Verze 2 (zatím NEIMPLEMENTOVAT)

E-mailový denní souhrn (SMTP secret), TED API, další kraje, export CSV,
párování na SoD v domistav-app.
