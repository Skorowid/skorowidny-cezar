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

