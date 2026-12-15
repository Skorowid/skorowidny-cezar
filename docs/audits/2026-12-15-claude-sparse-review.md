# Ponowne niezależne review: sparse worktree i context

Autor: Skorowid (review: Claude, zadanie `de27a5df`). Wersja: 1. Data: 2026-12-15. Status: zakończone.

**Werdykt: APPROVE dla `8660cd8b2c0aae43f43b8084b6692e18aa07a4da`.**

- Kandydat: `8660cd8b2c0aae43f43b8084b6692e18aa07a4da` (`cez/2ed780d8`).
- Zakres: `a36731f6..8660cd8b`. Resztę funkcji zaakceptowało poprzednie review `7a698b90`.
- Aktywny release: `106b123e-mob23b`, wskazany przez launcher `~/.local/bin/cezar-local`.
- Kodu, usługi, ustawień i danych nie zmieniono.

B1 jest naprawiony: kandydat zachowuje sparse checkout z live. Jedyna znaleziona różnica w działaniu to odrzucanie uszkodzonych markerów.

## B1: porównanie zachowania z live

Ten sam skrypt wywołał `createWorktreeWithOutcome` ze zbudowanego `dist` kandydata i z `dist` aktywnego release, na tymczasowych repozytoriach (Git 2.30.2). Porównano wynik, błąd, listę plików, indeks, `git status` i obecność markera.

| Przypadek | Kandydat | Względem live |
| --- | --- | --- |
| Nowa gałąź, 3 ścieżki (także ze spacją) | tylko wskazane katalogi i pliki nadrzędne, czysty status | tak samo |
| Reattach po skasowaniu katalogu | sparse, czysty status | tak samo |
| Brak ustawienia: nowa gałąź i reattach | pełny checkout | tak samo |
| Gotowy worktree ze zmianami, usunięciem w indeksie i nowym plikiem | zmiany nietknięte, także po usunięciu lub zepsuciu ustawienia | tak samo |
| Worktree przeniesiony przez `git worktree move` | użyty ponownie, zmiany nietknięte | tak samo |
| Pending dokończony po zmianie ustawienia | ścieżki z markera, marker usunięty | tak samo |
| Pending zablokowany przez `index.lock` | błąd, marker zostaje; po zdjęciu blokady dokończony | tak samo |
| Druga ścieżka w ustawieniu błędna | odmowa przed utworzeniem worktree | tak samo |
| Marker `[]`, `"big"`, `[1]`, `["--stdin"]`, `["/etc"]`, ścieżka z nową linią | odmowa, marker zostaje | live po cichu zostawiał same pliki główne |
| Marker `{}`, `null` | odmowa z czytelnym błędem | live też odmawiał, z błędem `paths is not iterable` |
| Marker, który nie jest JSON-em | odmowa | tak samo |

Gałęzi po `git worktree repair` nie uruchomiono osobno; jej kod odpowiada live. Wartość ustawienia zakończona cytowaną spacją albo pustym wpisem może teraz zostać odrzucona lub zachować spację, bo live używał `trimEnd`. PixelArt ma trzy zwykłe ścieżki, więc go to nie dotyczy.

## Porównanie `dist`

- Tarball i zainstalowany release różnią się dokładnie trzema plikami: `git-worktree.js`, `workflows/run.js`, `pixel-studio/pixel-studio.js`.
- Wszystkie trzy łatki są w kandydacie. Tekst `AUTONOMOUS_NUDGE` jest identyczny, a `pixel-studio.js` różni się tylko komentarzem.
- Żaden plik z live `dist` nie zniknął. Doszły `context-map`, `context-map-cli` i `init`.
- Zmienione pliki JS zgadzają się z listą rodzica. Linie usunięte względem live to kod przeniesiony do `init` albo zastąpiony backportami dispatch, launch-key i monitoringu.

## N1: lista eksportów w `context`

Naprawione. Sześć wariantów niepoprawnego kodu po ok. 262 KB przetworzono w 9–65 ms przy limicie sterty 1 GiB. Dla 1924 plików JS/TS tego repozytorium stara i nowa wersja dają identyczne eksporty i importy.

## Kontrole

Własny worktree na dokładnym SHA, `env -i`, izolowane `HOME` i `CEZ_HOME`, 1 worker, `MemoryMax=8G`, bez swapu, timeout 600 s.

| Komenda | Wynik |
| --- | --- |
| `npm ci` | PASS, 539 pakietów, lockfile bez zmian |
| `npm run typecheck` | PASS |
| `npm run build` | PASS, check:pack 1319 plików, 186 web/dist, 4 skills |
| `npm test -- --maxWorkers=1` (sparse, context, worktree, remotes, diff-base, retention, lifecycle, branch naming, izolacja, autosave) | pierwszy raz 294/295, powtórka 295/295 PASS, 23 pliki |
| `npm test -- --maxWorkers=1 packages/cezar/src/worktree-lifecycle/coordinator.test.ts` × 3 | 34/34 PASS za każdym razem |
| Testy sparse na kopii ze starym `git-worktree.ts` z `a36731f6` | 9 FAIL, 1 PASS, zgodnie z audytem rodzica |
| Te same testy na kandydacie | 10/10 PASS |
| `git diff --check a36731f6..8660cd8b` | PASS |

W pierwszym przebiegu test `shutdown drains the script process group…` przekroczył 5 s. Nie powtórzył się w czterech kolejnych przebiegach, w jednym zmierzono 322 ms. Przyczyny nie ustalono. Wygląda to na niestabilność testu, a nie skutek zmiany: testowany fixture nie używa `cezar.worktreeSparsePath`.

## Uwagi nieblokujące

Oba przypadki działają tak samo w live, więc wdrożenie niczego tu nie pogarsza.

- **U1.** Jeśli proces padnie między `git worktree add --no-checkout` a zapisem markera, następne uruchomienie uzna pusty worktree za gotowy. `git status` pokaże wtedy wszystkie pliki jako usunięte. Okno jest krótkie. Można je zamknąć, wykrywając worktree bez indeksu i bez markera.
- **U2.** Dokańczanie pending nadpisuje plik wpisany ręcznie w niedokończony worktree, gdy ma on tę samą ścieżkę co plik z repozytorium, a indeks jest pusty. Agent nie powinien tam jeszcze pracować, bo tworzenie worktree zakończyło się błędem. Zdanie o zachowaniu lokalnych zmian dotyczy więc gotowych worktree.

N2 (limit listy Git 2 MiB, więc `context` nie zadziała w PixelArt) i N3 (możliwa zbędna tura monitoringu) pozostają znanymi ograniczeniami.

## Ograniczenia

Nie uruchamiano pełnej suity, `test:package` (rodzic: 34/34), przeglądarki, smoke serwera, prawdziwych agentów ani generatorów. Nie tworzono worktree w prawdziwym PixelArt; odczytano tylko jego ustawienie. Sparse sprawdzono wyłącznie na Git 2.30.2.

APPROVE dotyczy tylko podanego SHA. Commit z tym raportem nie jest kandydatem do wdrożenia.
