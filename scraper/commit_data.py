"""Commit + push datových souborů, odolný vůči souběhu workflow.

Použití:  python scraper/commit_data.py --uklid      (krok hned po checkoutu)
          python scraper/commit_data.py "zpráva commitu" <cesta> [<cesta>…]

Proč samostatný skript (incident 19. 10. – 17. 11. 2026): workflow
commitovaly přes `git pull --rebase -X theirs`. Konflikt typu „soubor
smazán × změněn" (sken_meta.json) ale -X theirs nevyřeší, rebase zůstal
rozpracovaný v .git/rebase-merge a self-hosted pracovní adresář ho
přenášel do dalších běhů — 4 týdny každý PC běh hodinu počítal a pak
nic neuložil. Skript proto:
1. režim --uklid (hned po checkoutu, ještě bez spočítaných dat) zruší
   zaseknutý rebase/merge i s pracovním adresářem; vlastní commit pak
   na startu volá jen nedestruktivní `--quit` — `--abort` by vrátil
   pracovní adresář a tiše zahodil právě spočítaná data (ověřeno testem),
2. soubory, které TENTO běh změnil, položí CELÉ na aktuální origin/main
   (ostatní soubory zůstávají z main, takže souběžný commit jiného
   workflow se nepřemaže). Dřív se zkoušel `rebase -X theirs`, jenže
   textové sloučení JSON polí zdvojovalo řádky (incident 2. 12. 2026),
3. kumulativní archivy (_SJEDNOTIT) doplní klíče souběžného běhu,
4. push opakuje až 4× (souběžné běhy cloud/PC/smlouvy).
"""
from __future__ import annotations

import os
import subprocess
import sys


def git(*args: str, check: bool = True) -> subprocess.CompletedProcess:
    r = subprocess.run(["git", *args], capture_output=True, text=True,
                       encoding="utf-8", errors="replace")
    if check and r.returncode != 0:
        raise RuntimeError(f"git {' '.join(args)}: {r.stderr.strip()}")
    return r


def _uklid() -> None:
    """Destruktivní: zruší rozpracovaný rebase/merge VČ. pracovního
    adresáře. Jen na startu jobu nebo pro rebase, který spustil tento
    skript (vlastní commit je bezpečně uložený v `mine`)."""
    git("rebase", "--abort", check=False)
    git("merge", "--abort", check=False)


def _zapomen_rozpracovane() -> None:
    """Nedestruktivní: zahodí jen stav rebase/merge, soubory nechá."""
    git("rebase", "--quit", check=False)
    git("merge", "--quit", check=False)


def _poloz_na_main(mine: str, changed: list[str], msg: str) -> None:
    """Záložní cesta: změněné soubory běhu nad aktuální origin/main."""
    git("reset", "--hard", "origin/main")
    for path in changed:
        if git("cat-file", "-e", f"{mine}:{path}", check=False).returncode == 0:
            git("checkout", mine, "--", path)
        else:                           # běh soubor smazal
            git("rm", "-q", "--ignore-unmatch", "--", path)
    git("add", "--", *changed)
    if git("diff", "--cached", "--quiet", check=False).returncode != 0:
        git("commit", "-q", "-m", msg)


# Kumulativní archivy: souběžné běhy (cloud × PC v 8:00) si je jinak
# přepisují celé — -X theirs vezme verzi pozdějšího běhu a verdikty
# posouzené souběžným během zmizí (17. 11.: 555 → 532, znovu by se
# platily tokeny). Klíče z origin/main, které tento běh nemá, se proto
# doplní. Jen tam, kde přidání nemůže porušit pravidlo souboru
# (dokumenty.json ne — dokument smí patřit jen jedné zakázce).
_SJEDNOTIT = {"docs/data/ai_filter.json": "verdikty",
              "docs/data/ucasti.json": "ucasti"}


def _nove_radky(changed: list[str], mine: str) -> bool:
    """tenders.json: zakázky, které souběžný běh PŘIDAL (nejsou ve
    společném základu) a tento běh je nemá, se připojí — jinak by
    pomíjivý PVU záznam mohl zmizet dřív, než ho další běh stáhne znovu.
    Id přítomná v základu se nepřidávají (mohl je tento běh záměrně
    sloučit nebo vyřadit geo filtrem)."""
    import json
    from pathlib import Path
    path = "docs/data/tenders.json"
    if path not in changed or not Path(path).exists():
        return False
    base = git("merge-base", mine, "origin/main", check=False).stdout.strip()
    try:
        jejich = json.loads(git("show", f"origin/main:{path}").stdout)
        zaklad = ({t.get("id") for t in json.loads(
            git("show", f"{base}:{path}").stdout)} if base else None)
        data = json.loads(Path(path).read_text("utf-8"))
    except (ValueError, RuntimeError, AttributeError):
        return False
    if zaklad is None or not isinstance(data, list):
        return False
    moje = {t.get("id") for t in data}
    nove = [t for t in jejich
            if t.get("id") not in moje and t.get("id") not in zaklad]
    if not nove:
        return False
    data.extend({t["id"]: t for t in nove}.values())
    Path(path).write_text(json.dumps(data, ensure_ascii=False, indent=1),
                          "utf-8")
    git("add", "--", path)
    print(f"{path}: připojeno {len(nove)} nových zakázek souběžného běhu")
    return True


def _sjednot(changed: list[str], msg: str, mine: str = "") -> None:
    import json
    from pathlib import Path
    zmena = _nove_radky(changed, mine) if mine else False
    for path, sekce in _SJEDNOTIT.items():
        if path not in changed or not Path(path).exists():
            continue
        r = git("show", f"origin/main:{path}", check=False)
        if r.returncode != 0:
            continue
        try:
            jejich = json.loads(r.stdout).get(sekce) or {}
            data = json.loads(Path(path).read_text("utf-8"))
        except (ValueError, AttributeError):
            continue
        moje = data.setdefault(sekce, {})
        chybi = {k: v for k, v in jejich.items() if k not in moje}
        if not chybi:
            continue
        moje.update(chybi)
        meta = data.get("meta")
        if isinstance(meta, dict) and sekce == "verdikty":
            counts: dict = {"ano": 0, "ne": 0, "nejisto": 0}
            for v in moje.values():
                counts[v.get("verdikt")] = counts.get(v.get("verdikt"), 0) + 1
            meta["celkem"], meta["counts"] = len(moje), counts
        elif isinstance(meta, dict) and sekce == "ucasti":
            meta["count"] = len(moje)
            for k in ("vyhra", "prohra", "ceka"):
                meta[k] = sum(1 for v in moje.values() if v.get("vysledek") == k)
        Path(path).write_text(json.dumps(data, ensure_ascii=False, indent=1),
                              "utf-8")
        git("add", "--", path)
        zmena = True
        print(f"{path}: doplněno {len(chybi)} záznamů ze souběžného běhu")
    if zmena and git("diff", "--cached", "--quiet", check=False).returncode:
        vlastni = (git("rev-parse", "HEAD").stdout
                   != git("rev-parse", "origin/main").stdout)
        git("commit", "-q", *(["--amend", "--no-edit"] if vlastni
                              else ["-m", msg]))


def main(msg: str, paths: list[str]) -> int:
    _zapomen_rozpracovane()
    # identita bota jen pro tento proces — `git config` by ji natrvalo
    # zapsal do repa a při ručním spuštění přepsal autora uživatele
    for kdo in ("AUTHOR", "COMMITTER"):
        os.environ[f"GIT_{kdo}_NAME"] = "domistav-tendry-bot"
        os.environ[f"GIT_{kdo}_EMAIL"] = "actions@users.noreply.github.com"
    git("add", "-A", "--", *paths)
    if git("diff", "--cached", "--quiet", check=False).returncode == 0:
        print("Beze změn.")
        return 0
    git("commit", "-q", "-m", msg)
    mine = git("rev-parse", "HEAD").stdout.strip()
    changed = git("diff", "--name-only", f"{mine}~1", mine).stdout.split()

    for pokus in range(1, 5):
        git("fetch", "-q", "origin", "main")
        # ŽÁDNÝ rebase: textové 3cestné sloučení JSON polí spojí
        # nekonfliktní bloky obou souběžných běhů ⇒ zdvojené řádky
        # (2. 12. 2026: cloud × sken, +554 duplicit v tenders.json).
        # Soubory běhu se vždy položí celé na aktuální origin/main;
        # kumulativní archivy pak doplní _sjednot.
        _poloz_na_main(mine, changed, msg)
        _sjednot(changed, msg, mine)
        if git("push", "origin", "HEAD:main", check=False).returncode == 0:
            print(f"Pushnuto (pokus {pokus}): {msg}")
            return 0
        print(f"pokus {pokus}: push odmítnut (souběžný commit) — znovu")
    _uklid()
    print("CHYBA: push se nepodařil ani na 4. pokus.", file=sys.stderr)
    return 1


if __name__ == "__main__":
    if sys.argv[1:] == ["--uklid"]:
        _uklid()
        print("Úklid gitu: případný rozpracovaný rebase/merge zrušen.")
        sys.exit(0)
    if len(sys.argv) < 3:
        print(__doc__, file=sys.stderr)
        sys.exit(2)
    sys.exit(main(sys.argv[1], sys.argv[2:]))
