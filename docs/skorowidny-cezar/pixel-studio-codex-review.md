# Pixel Studio — niezależny przegląd Codex przed instalacją

Autor: Skorowid · Wersja 1.0 · 2026-12-01 · Status: ponowny przegląd, zmiany wymagane

Źródła: `origin/feat/pixel-studio-model3d` 3ca91c8a9800a55cf41a511c51af4014a743e0ff; baza `origin/skorowidny/main` 7609f81d42189bb9ced672452e7d21a73d8cf1ff; wcześniejszy przegląd `origin/review/pixel-studio-install:docs/skorowidny-cezar/pixel-studio-install-review.md`; [changes.md](changes.md), wpis 2026-12-01; kod rendererów PixelForge `origin/pc/line-candidate` e4bbfce87aa6c1a9fb3c164ae8f19685c4941181 (lokalny ref, odczyt bez aktualizowania zdalnego repozytorium).

## Poprzedni przegląd 3ca91c8a (historyczny)

### B1 — timeout pozostawia działający renderer i Chromium (blokujące)

`packages/cezar/src/pixel-studio/pixel-studio.ts:479` uruchamia Pythona, a `:488–490` po 300 s wysyła `SIGTERM` tylko do tego procesu i natychmiast zwraca 409. PixelForge podczas tworzenia model3d uruchamia kolejny proces `node` przez `subprocess.run` (`tools/pixelforge/pixelforge/model3d/render.py:122,140–141`), ten uruchamia Chromium (`tools/pixelforge/renderer3d/render.mjs:53`). Na Linuksie sygnał do rodzica nie jest automatycznie przekazywany potomkom. Gdy timeout nastąpi w czasie renderowania, Node i Chromium mogą kontynuować zużywanie CPU/pamięci i zapisywać wyniki po odpowiedzi; po śmierci Pythona jego własny limit 900 s również nie nadzoruje już renderera. Powtórne próby mogą zwiększać liczbę takich procesów. Dotyczy to także 30-sekundowego timeoutu innych narzędzi, jeśli ich worker ma potomków. Komunikat „worker was stopped” nie dowodzi zakończenia całego drzewa; nie ma też oczekiwania na exit ani eskalacji przy zignorowanym SIGTERM.

Test `packages/cezar/src/pixel-studio/pixel-studio-model3d.test.ts:192–198` używa `exec sleep`, więc sprawdza wyłącznie jeden PID i nie wykrywa tej sytuacji. Przed instalacją zapewnić ograniczone w czasie zakończenie i zebranie całego drzewa procesów, również przy nieobsłużonym SIGTERM, oraz test z potomkiem, który rzeczywiście pozostawałby przy życiu po zakończeniu rodzica. Upewnić się, że sprzątanie katalogu tymczasowego i komunikat 409 odpowiadają rzeczywistemu stanowi.

## Zakres i dowody

Przejrzano diff 7609f81d..3ca91c8a, kontrakt i łańcuch tras, walidację referencji i plików, generowanie argumentów bez powłoki, limity i sprzątanie fit/create, zmiany UI oraz lockfile i sposób pakowania wskazany w dotychczasowym raporcie. Ścieżki referencji hero przechodzą przez `realpath` katalogu uploadów albo istniejącą walidację pliku zadania; referencje stylów są ograniczone do par z listingu i `realpath` katalogu stylów. Trasy mutujące sprawdzają tryb lokalny; nowe trasy są częścią łańcucha Hono. To przegląd kodu, nie dowód odporności na równoczesną podmianę plików przez inny lokalny proces.

Nie uruchamiano testów ani buildu: ten worktree nie ma zainstalowanych zależności; instalacja pakietów nie była zlecona. Wpis w [changes.md](changes.md) zgłasza zielony typecheck, build z check:pack, test:unit, test:package oraz 103 testy z prawdziwym PixelForge, a pełny `npm test` pozostaje niezielony (70 nieudanych przed ponowieniem podzbiorów). Są to wyniki autora, nie niezależnie powtórzone wyniki tego przeglądu. Dokument wskazuje inny commit PixelForge (`8f6667f9f`) niż obecny lokalny ref `origin/pc/line-candidate` (`e4bbfce8`); przed instalacją należy potwierdzić dokładną wersję PixelForge i jej zgodność, a nie zakładać tożsamości tych rewizji. Instalacji, restartu i prób na działającej usłudze nie wykonywano.

Repozytorium w tej rewizji nie zawiera głównego `INDEX.md`; raport znajduje się w katalogu wskazanym w zleceniu. Po poprawce B1 potrzebne są powtórny przegląd i odpowiednie testy procesu oraz bramki instalacyjnej.


## Re-review 863dc4b0

**Werdykt: CHANGES.** Instalacja 863dc4b0 pozostaje zablokowana.

### B1 — częściowo naprawione, pozostaje blokujące

`packages/cezar/src/pixel-studio/pixel-studio.ts:482–500` wysyła teraz sygnały do grupy i znalezionych potomków, eskaluje do SIGKILL i czeka na potwierdzenie; testy obejmują również potomka po `setsid`. To usuwa wcześniej opisany przypadek, gdy wszyscy potomkowie istnieją w chwili pierwszego skanowania. Nie dowodzi jednak zamknięcia całego drzewa: lista jest migawką `/proc` (`:485–487`), a kolejne skany wyszukują wyłącznie potomków pierwotnego PID (`:490–491`). Potomek, który powstanie po migawce, opuści grupę i zostanie osierocony po zakończeniu rodzica przed następnym skanem, nie zostanie znaleziony ani uwzględniony w potwierdzeniu (`:492`). Jest to analiza wyścigu, bez niezależnego odtworzenia; istniejący test tworzy oba procesy przed timeoutem. Potrzebne jest rozwiązanie obejmujące także ten przypadek i odpowiedni test.

### B2 — odpowiedź sukcesu podczas zatrzymywania (blokujące)

Po wyzwoleniu timeoutu `startJob` ustawia `stopping` i asynchronicznie czeka na `stopProcessTree` (`pixel-studio.ts:578–585`), lecz handler stdout nadal akceptuje pierwszą linię i rozwiązuje tę samą obietnicę (`:587–593`). Jeśli worker wypisze poprawny JSON po timeoutcie, np. gdy obsłuży lub zignoruje SIGTERM podczas tworzenia zadania, sukces wygrywa z późniejszym odrzuceniem: klient dostaje utworzone zadanie, mimo że jest ono właśnie zatrzymywane, a `finally` usuwa katalog anchors przed zakończeniem zatrzymywania (`:600–604`). Test timeoutu nie emituje linii w tym okresie. Należy zablokować sukces po rozpoczęciu zatrzymywania i sprawdzić ten scenariusz. To wniosek ze ścieżki kodu, nie odtworzony testem.

### Zakres i niezależna weryfikacja

Przejrzano diff `3ca91c8a..863dc4b0`, kod i testy sprzątania oraz [changes.md](changes.md). Wskazana wersja PixelForge to `PixelArt_Skorowid_Games` main `e4bbfce87` (`tools/pixelforge`), zgodnie z wyjaśnieniem właściciela; testów z rzeczywistym PixelForge nie powtarzano.

- `timeout 900 npm run typecheck` w checkout 863dc4b0: PASS.
- `timeout 900 npx vitest run src/pixel-studio` w `packages/cezar`: PASS, 3 pliki, 41 testów passed, 6 skipped; npm wypisał ostrzeżenia konfiguracji i `ENOWORKSPACES`, lecz Vitest zakończył się kodem 0.

Nie wykonywano instalacji, wdrożenia ani restartu cezar. Wynik ogranicza się do przeglądu i powyższych kontroli; sześć pominiętych testów nie stanowi dowodu działania z rzeczywistym PixelForge.
