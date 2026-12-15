# Niezależne review kandydata a36731f6

Autor: Skorowid (review: Claude, zadanie `1ae6b092`). Wersja: 1. Data: 2026-12-15. Status: zakończone.

**Werdykt: CHANGES. Nie wdrażać: kandydat cofa jedną używaną funkcję aktywnego release (B1).**

- Kandydat: `a36731f6dbacae3a688e5377233de8bd93b5c0ff` (`cez/2ed780d8`), kod z `c51482ed0ea1fd1cc96dfdae24e015d646af9f73`.
- Aktywny release: `106b123e-mob23b`, wskazany przez launcher `~/.local/bin/cezar-local`.
- Usługi, launchera, ustawień i kodu nie zmieniono.

Poza B1 kandydat jest poprawny: P1 i D1 z review `231e4f2e` są naprawione, a uruchomione testy przechodzą.

## B1 (bloker). Brakuje sparse checkout dla worktree zadań

Aktywny release to nie tylko commit `106b123e` i łatka MCP. Po instalacji zmieniono w nim ręcznie trzy pliki. Widać to po porównaniu z tarballem leżącym w tym samym katalogu release:

| Plik w `dist` | Zmiana w live | W kandydacie |
| --- | --- | --- |
| `pixel-studio/pixel-studio.js` | `isPixelLauncher`, samodzielny checkout, bramka QA eksportu | jest; różni się tylko komentarz |
| `workflows/run.js` | treść `AUTONOMOUS_NUDGE` respektująca pauzę | jest |
| `git-worktree.js` (2026-12-04 22:54) | sparse checkout z `git config cezar.worktreeSparsePath` | **brak** |

`worktreeSparsePath` nie występuje w żadnym commicie (`git log --all -S`). `SOURCE_SHA` mówi, że zmieniono tylko `pixel-studio.js`, więc nie wspomina o tej łatce. Katalog `releases/106b123e` też ją zawiera, dlatego porównanie obu katalogów release jej nie pokazuje.

Funkcja jest używana. `PixelArt_Skorowid_Games` ma ustawione trzy ścieżki: `docs/plan/hero80`, `tools/pixelforge`, `docs/games/brinkrunners/animation`. Istniejący worktree zadania w tym projekcie jest w trybie sparse.

Próba na tymczasowym repozytorium z `cezar.worktreeSparsePath=keep`, wywołanie `createWorktree`:

```
live  keep/a.txt root.txt
cand  keep/a.txt big/b.txt root.txt
```

Skutek wdrożenia: każde nowe zadanie w PixelArt dostałoby pełny checkout. HEAD tego repozytorium to 125 104 pliki i 10,8 GB, a katalogi sparse mają 29,9 MB (plus pliki z katalogów nadrzędnych). Na dysku jest 40 GB wolnego (89% zajęte), więc wystarczą 3–4 zadania, żeby go zapełnić lub zatrzymać się na limicie wolnego miejsca.

Co zrobić:

1. Przenieść do `packages/cezar/src/git-worktree.ts` funkcje `sparsePaths` i `completeSparseCheckout` oraz ich wywołania w `createWorktreeWithOutcome` (nowa gałąź, istniejąca gałąź, wznowienie po przerwaniu przez `cezar-sparse-pending.json`). Wzór: `releases/106b123e-mob23b/node_modules/@open-mercato/cezar/dist/git-worktree.js`, linie 279–390.
2. Dodać testy: tylko wskazane katalogi i czysty `git status`; brak ustawienia = pełny checkout; błędna ścieżka = odmowa; dokończenie przerwanego checkoutu.
3. Opisać ustawienie w dokumentacji forka.
4. Powtórzyć porównanie zbudowanego `dist` z zainstalowanym `dist`, a nie tylko porównanie commitów.

## Uwagi nieblokujące

- **N1. `context` zużywa pamięć kwadratowo przy `export{` bez zamknięcia.** Sam lekser jest liniowy (256 KB do 23 ms). Pętla listy eksportów w `context-map.ts` skanuje jednak do końca pliku przy każdym `export {`. Plik 16 KB daje 2,7 mln wpisów i 0,5 s, plik 32 KB 11 mln wpisów, 2,2 s i 1,7 GB RSS. Z tego trendu plik bliski 256 KB wyczerpie pamięć. Dotyczy tylko niepoprawnego kodu i jednorazowego procesu CLI. Wystarczy przerwać pętlę na kolejnym `export` albo ograniczyć liczbę wpisów. Zdanie z audytu o pojedynczym przebiegu jest prawdziwe tylko dla leksera.
- **N2. `context` nie zadziała w PixelArt.** Lista plików ma tam 8,9 MB przy limicie 2 MiB, więc wynikiem będzie `unavailable`. To udokumentowany limit, ale właśnie największe repozytorium nie skorzysta z optymalizatora. Wniosek z rozmiaru listy i kodu; komendy tam nie uruchamiano.
- **N3.** Możliwa jedna zbędna tura, gdy dziecko ruszy w trakcie sondy PR (N4 z poprzedniego review), pozostaje bez zmian.
- **N4.** `git diff --check` zgłasza pustą linię na końcu `2026-12-15-reintegration-deployment.md`; audyt rodzica podaje PASS.

## Co potwierdzono

| Obszar | Wynik |
| --- | --- |
| D1, 18 commitów live | `106b123e` jest przodkiem kandydata, `git cherry` puste. Bez znaczników konfliktu. |
| Pixel Studio: UI i kontrakt | Brak różnic w `packages/web`, w kontrakcie Pixel Studio i w zależnościach. Zbudowany web po pominięciu hashy w nazwach różni się jednym plikiem: nowe pole `account` w kontrakcie dispatch. |
| Trasy API | Żadna trasa z live nie zniknęła. |
| Łatka MCP | Live i kandydat odpowiadają tak samo dla 5 wpisów (własny venv, obcy Python, stary układ, ścieżka względna, ścieżka z `..`) i tak samo rozpoznają skonfigurowany `/home/vix/ai-projects/pixel-studio`. |
| P1, `scanLimited` | Sonda poprzedniego review (40 × 250 KiB i `z.ts`) daje teraz `true`, a `z.ts` zostaje znaleziony. `export type {}` i `const enum` działają. |
| Odczyt `context` | Dowiązania pliku i katalogu poza repozytorium odrzucone; `O_NOFOLLOW`, kontrola deskryptora, limity pliku, sumy i wyjścia obecne. |
| Monitoring | Brak odpowiedzi, zmiana PR, timeout 60 s i 5 cichych sprawdzeń budzą zadanie; limit 40 zachowany; sonda wygasa po wiadomości, anulowaniu i wyjściu z monitoringu (kod i testy). |
| Dispatch | Konto dziedziczone tylko przy tym samym runnerze, nieznane konto = 409. |
| Telemetria | Brak `stats.openmercato`, `x-cezar-sid`, `skills-update`, `star-count`. Jedyna trasa `telemetry` to lokalny dashboard, obecny też w live. Zestaw domen w `dist` i web jest identyczny z live. Nie jest to audyt ruchu sieciowego. |

Nowość względem live: monitoring zadania z zadeklarowanym PR wywołuje `gh pr view` na koncie użytkownika. Wyłącza to `CEZ_MONITORING_PR_WATCH=0`.

## Kontrole

Własny worktree na dokładnym SHA. `env -i`, 1 worker, `MemoryMax=8G`, bez swapu, timeout do 600 s, `CEZ_HOME` izolowane przez `vitest.setup`.

| Komenda | Wynik |
| --- | --- |
| `npm ci` | PASS, 539 pakietów, lockfile bez zmian |
| `npm run typecheck` | PASS |
| `npm run build` (świeży worktree) | PASS, check:pack 1319 plików, 186 web/dist, 4 skills |
| `npm test`: Pixel Studio (serwer, API, web) i context | 15 plików, 187 PASS, 9 skip |
| `npm test`: monitoring, dispatch, launch-key, init, GitHub, auto-resume, fallback, usage-limit, handoff, kontrakt i trasy | 36 plików, 507/507 PASS |
| `npm run test:unit` | 50/50 PASS |
| `npm run test:package` | 34/34 PASS |
| `python3 -m unittest discover -s fork/tools -p test_upstream_report.py -q` | 11/11 PASS |
| Zbudowane CLI `context isPixelLauncher --max-chars 1500` | PASS, kod 0, 876 plików, `scan limited: true` |
| `diff -r` tarball / zainstalowany release / zbudowany kandydat | wykrył B1 |

Timeout watchdoga `auto-resume` opisany przez rodzica nie powtórzył się.

Ograniczenia: 9 testów pominięto, bo wymagają `PIXELFORGE_TEST_PKG`. Nie uruchamiano pełnej suity, przeglądarki z WebGL, smoke serwera, prawdziwych agentów ani płatnych generatorów. Testu P1 nie uruchamiano ponownie na starym kodzie; czerwony wynik pochodzi z poprzedniego review i audytu rodzica.

## Warunek APPROVE

Naprawa B1 z testami i ponowne review nowego SHA, ograniczone do tej zmiany i porównania `dist`. N1–N4 nie blokują.
