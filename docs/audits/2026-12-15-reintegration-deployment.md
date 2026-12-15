# Ponowna integracja aktualizacji i przygotowanie wdrożenia

Autor: Skorowid. Wersja: 1. Data: 2026-12-15. Status: kandydat, review i wdrożenie oczekujące.

## Zakres

Kod: `c51482ed` na `cez/2ed780d8`. Poprzedni kandydat: `eb9f3c3b`. Aktywna wersja przy rozpoczęciu: `106b123e-mob23b`.

Scalono `106b123e` bez cofania jego Pixel Studio/Forma; merge-base --is-ancestor daje 0, git cherry HEAD 106b123e jest puste. Konflikty dokumentacji i testów rozwiązano zachowując obie strony. UI Pixel Studio i jego kontrakt odpowiadają aktywnej bazie, wraz z dodatkowymi poprawkami forka.

Review `231e4f2e` błędnie utożsamiło obecność `714f71cc` z obecnością łatki MCP. Ten commit zmieniał tylko dokumentację. Porównanie faktycznego release wykazało funkcję `isPixelLauncher` w dist, nieobecną w źródłach. Przeniesiono ją do TypeScript i dodano regresję dla własnego venv, obcego Pythona, ścieżki względnej i transportu HTTP. Pozostaje obsługa starego układu oraz wcześniejsza bramka QA eksportu.

Poprawiono P1: pominięcie pliku, który nie mieści się w pozostałym limicie bajtów, ustawia scanLimited. Późniejsze mniejsze pliki nadal są skanowane. Nowy test na 33 plikach po 250 KiB + małym pliku był czerwony na starym kodzie (false zamiast true) i zielony po zmianie. Nowy test MCP również potwierdził brak poprawki przed jej wprowadzeniem.

Uwagi N1–N3: listy export type i const enum rozpoznawane; lexer wykonuje pojedynczy przebieg bez backtrackingu; test 200 KB niezamkniętych escaped quotes mieści się w 3 s. Dokumentacja wskazuje fałszywe/brakujące trafienia przy regex/JSX; to nadal heurystyka. N4 (możliwa jedna dodatkowa tura przy uruchomieniu dziecka w trakcie sondy PR) nie był blockerem poprzedniego review; bez zmiany mechanizmu.

## Weryfikacja

Czyste npm ci z lockfile, bez nowych wersji zależności. Ciężkie kontrole pojedynczo, MemoryMax=8G, MemorySwapMax=0, NODE_OPTIONS heap 4096 MiB, jeden worker, timeout 300–600 s. Testy przez env -i z HOME/PATH/USER/TMPDIR; CEZ_HOME izolowane przez vitest.setup. PixelForge wskazany na istniejący samodzielny checkout `/home/vix/ai-projects/pixel-studio`.

- Context: 21/21 PASS.
- Pierwsza integracja Pixel Studio/server/web oraz auto-resume, fallback i usage-limit: 246 PASS, 9 skip, 2 FAIL. Jeden to celowo dodany czerwony test MCP, drugi timeout oczekiwania 20 s w watchdog auto-resume.
- Po poprawce pełne pixel-studio.test.ts i auto-resume.test.ts: 70 PASS, 5 skip, 0 FAIL. Bez osłabiania testów ani zwiększania timeoutów. Pierwszy timeout zapisany jako obserwacja, przyczyna niepotwierdzona.
- Real Forma: testy tworzenia GLB/PNG i błędów silnika zaliczone w zestawie integracyjnym. Nie uruchamiano generowania grafiki u dostawcy. Testy wymagające opt-in PIXELFORGE_TEST_PKG nieuruchomione; zwykły lokalny CLI przetestowany na tymczasowym repozytorium.
- Brak dopasowań stats.openmercato, x-cezar-sid, /api/v1/telemetry, skills-update, star-count w runtime TS/TSX; nie jest to audyt ruchu wszystkich zależności.

- Regresje po merge (monitoring, dispatch, context, CLI, kontrakt, UI): 22 pliki, 484/484 PASS. Log `/tmp/cez-2ed-regression.log`.
- `npm run typecheck`: PASS wszystkich pakietów; log `/tmp/cez-2ed-typecheck.log`.
- Czysty `npm run build`: PASS; wcześniejsze wygenerowane katalogi przeniesione do `/tmp/cez-2ed-build-before.*`, check:pack 1319 plików, 186 web/dist, 4 skills. Log `/tmp/cez-2ed-build.log`.
- `npm run test:package`: 34/34 PASS, rzeczywiste pakowanie/instalacja, CLI dry-run i singleton/recovery; `/tmp/cez-2ed-package.log`.
- `npm run test:unit`: 50/50 PASS; `/tmp/cez-2ed-unit.log`.
- `python3 -m unittest discover -s fork/tools -p test_upstream_report.py -q`: 11/11 PASS.
- Zbudowane CLI `context isPixelLauncher --max-chars 1500`: poprawne wskazanie pixel-studio.ts, 876 plików/8388466 bajtów, scan limited=true.
- Brak usuniętej telemetrii w nowym dist JS; git diff --check PASS.

Nie uruchamiano całej wielotysięcznej suity ani przeglądarkowej weryfikacji WebGL. Testy formularzy używają jsdom i nie renderują prawdziwego 3D. Usługa dotychczas niezmieniona.

## Bramka wdrożenia

Właściciel zlecił ponowne przygotowanie, review przez Claude i wdrożenie przez rodzica. Review ma sprawdzić dokładny kandydat i zachowanie wszystkich funkcji aktywnego release. Przy APPROVE rodzic pakuje ten sam commit, instaluje osobny lokalny release, wykonuje izolowany smoke (bez realnych agentów), przygotowuje przełączenie i rollback oraz sprawdza aktualny launcher przed przełączeniem. Istniejące dane i ustawienia pozostają. Restart usługi control-group może zakończyć sesję wdrażającą, dlatego przełączenie musi działać poza jej cgroup i samo sprawdzić health/wycofać nieudany start. Nie wykonujemy push ani merge do gałęzi bazowej.

## Druga korekta po review Claude 1ae6b092

Review `7a698b90` dało CHANGES: aktywny release zawierał również sparse checkout w `git-worktree.js`. Własne porównanie SHA256 tarballa z zainstalowanymi plikami potwierdziło dokładnie trzy zmodyfikowane pliki: git-worktree.js, pixel-studio/pixel-studio.js, workflows/run.js. SOURCE_SHA nie opisywało pierwszej łatki.

Przeniesiono sparsePaths/completeSparseCheckout oraz wszystkie wywołania (nowa gałąź, reattach, zarejestrowany/przeniesiony/naprawiony worktree). Zachowano markery i pełny domyślny checkout. Dodano walidację markerów analogiczną do ścieżek z config. Żadne ustawienia rzeczywistych projektów nie były modyfikowane. Testy sparse przed zmianą: 9 FAIL, 1 PASS (domyślny pełny checkout); po zmianie 10/10 PASS.

N1: pętla list eksportów również zużywa tokeny jednokrotnie, wznawiając od kolejnej deklaracji przy brakującym nawiasie. Test 30 000 powtórzeń export{ + końcowa deklaracja daje jeden eksport, przy 1 GiB limitu heap. N2 (lista Git >2 MiB zwraca unavailable) pozostaje udokumentowanym ograniczeniem; N3 z poprzedniego review bez zmian. Usunięto nadmiarową pustą linię na końcu audytu (N4).

Weryfikacja nowej zmiany:
- sparse + context + CLI: 32/32 PASS, /tmp/cez-sparse-green.log.
- Konsumenci: git-worktree, git-remotes, git-diff-base, lifecycle, retention-rematerialize, worktrees API, branch naming i dispatch-engine: 19 plików, 307/307 PASS, /tmp/cez-sparse-consumers.log.
- npm run typecheck i npm run build: PASS, check:pack 1319/186/4; /tmp/cez-sparse-typecheck.log, /tmp/cez-sparse-build.log.
- Porównanie całego live dist JS z buildem: brak usuniętych plików. Różnice: contract/index, dispatch/prompts i task-cli, git-worktree, handoff, index, pixel-studio/pixel-studio (tylko komentarz), server/forge/github, server/launch-key, server/server, workflows/run. Pokrywają nową funkcjonalność i przeniesione patche; pozostałe pliki live identyczne.
- git diff --check PASS.

npm run test:package po drugiej korekcie: 34/34 PASS, /tmp/cez-sparse-package.log.

Kolejny review musi potwierdzić nowy SHA przed wdrożeniem.
