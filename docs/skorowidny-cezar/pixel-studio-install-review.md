# Pixel Studio: przegląd przed instalacją (Styl + „Model 3D -> klatki”)

Autor: Skorowid · Wersja 0.1 · 2026-11-30 · Status: PRZEGLĄD (read-only), decyzja o instalacji należy do właściciela

Źródła:
- skorowidny-cezar `origin/feat/pixel-studio-styles` `68709e5a`, `origin/feat/pixel-studio-model3d` `0e66b680` (zawiera styles)
- baza: `origin/skorowidny/main` `7609f81d`; wdrożone lokalnie i na VM: `86f65630` (0.19.0)
- plan instalacji drugiej strony: PixelArt_Skorowid_Games `origin/pc/pixelforge-model3d` `7af6b581f`,
  `docs/analyses/2026-11-30-pixel-studio-install-plan.md` i `docs/audits/2026-11-30-pixelforge-model3d.md`
- poprzednia weryfikacja: [pixel-studio-verification.md](pixel-studio-verification.md), opis: [pixel-studio.md](pixel-studio.md)

Zlecenie: konsultacja od root `6f9d7d69` (PixelArt_Skorowid_Games). Nic nie zostało scalone, zainstalowane ani zrestartowane.

## Werdykt

**POPRAWKI przed instalacją — kod jest w dobrym stanie, brakuje bramek weryfikacji.** Nie znalazłem błędu blokującego
w kodzie; zmiany są addytywne i odizolowane od reszty cezara. Do instalacji brakuje pełnej bramki repo (B1), testu
z prawdziwym PixelForge (B2) i aktualizacji PixelForge na obu maszynach (B3). Po domknięciu B1–B3 gałąź
`feat/pixel-studio-model3d` można scalić fast-forward do `skorowidny/main` i wdrożyć zwykłą procedurą releases.

## 1. Gotowość kodu do scalenia

### 1.1. Co zweryfikowałem (dowody)

Metoda: checkout `0e66b680` w worktree tego zadania, `node_modules` podlinkowane z głównej kopii skorowidny-cezar
(pakiety workspace wskazywały na worktree), bez `npm ci` (zakaz instalacji; 10% wolnego dysku). `three` nie jest
nigdzie zainstalowane na tej maszynie.

| Kryterium | Status | Dowód |
|---|---|---|
| Typecheck contract / api-client / server (+ build:server, inline-contract) | met | `npm run typecheck`: brak błędów do kroku web |
| Typecheck web | partial | jedyne błędy: `TS2307 Cannot find module 'three'` w `pixel-studio-model3d-viewer.tsx:16,20` — brak instalacji, nie wada kodu; autor zgłasza exit 0 przy pełnej instalacji (niezweryfikowane niezależnie) |
| Testy pixel-studio + parity (`npm test -- pixel-studio route-parity contract-parity typed-bodies versioned-surface bc-route-inventory`) | partial | 27 plików: 25 PASS, 2 FAIL tylko przez brak `three` (`pixel-studio-model3d-form.test.tsx`, `pixel-studio-route.test.tsx`: vite import-analysis `import("three")`); 114 passed, 7 skipped |
| Testy z prawdziwym PixelForge | missing | 7 skipped: `describe.skipIf(!realPkg …)` w `pixel-studio-model3d.test.ts:168,200`, `it.skipIf(!PIXELFORGE_TEST_PKG)` w `pixel-studio-api.test.ts:155` |
| Pełne `npm test`, `npm run test:unit`, `npm run build` (check:pack), `npm run test:package` | missing | nie uruchomione ani przez autora, ani tutaj; audyt PixelArt cytuje tylko `npx vitest run … pixel-studio route-parity` (102 passed / 7 skipped) |
| Kontrakt API | met | wszystkie kształty w `packages/contract/src/pixel-studio.ts` jako zod; trasy łańcuchowane w rodzinie Pixel Studio, walidacja jako middleware (`jsonZodValidator`, `paramZodValidator`); BACKWARD_COMPATIBILITY.md §2 uzupełnione o 4 trasy; parity/inventory PASS |
| Wpływ na resztę cezara | met | diff dotyka tylko `pixel-studio*`, `server.ts` (import + 4 trasy + 2 wywołania clear cache), `client.ts`/`queries.ts`, `packages/web/package.json`, lockfile, BC i docs; brak nowej zmiennej `CEZ_*` (`.env.example` bez zmian — poprawnie); `three` wyłącznie w `packages/web` i ładowane leniwie (`await import('three')`), więc trafia do osobnego chunku `web/dist`, nie do zależności runtime opublikowanego pakietu |

### 1.2. Bezpieczeństwo tras plików

| Trasa / ścieżka | Ocena |
|---|---|
| `GET styles/:styleId/references/:name` | dobrze: param walidowany regexem, serwowane tylko pary z bieżącego listingu PixelForge, `realpath` wewnątrz `<pkg>/styles/`, tylko `.png`, `nosniff`, `CSP: default-src 'none'; sandbox` |
| obrazy hero (`upload:<name>` / `<jobId>/<plik>`) | dobrze: wspólny `fileRefPath` → `safeUploadPath` (realpath w katalogu uploadów) lub istniejący `resolveJobFile`; dodatkowo tylko PNG/JPEG/WebP |
| plik anchors | dobrze: schemat `.strict()`, plik tworzony z `flag: 'wx'`, nazwa generowana przez serwer |
| `POST model3d/fit` | dobrze: 409 na hostowanym kokpicie, tmp przez `mkdtemp`, zawsze `rm` w `finally`, limit 32 MB na `fit.json`/`mesh.json`, wynik walidowany (`pixelMeshSchema`) |
| `POST jobs` ze stylem | dobrze: nieznany styl odrzucany przed workerem (stary PixelForge czytałby id jako ścieżkę obrazu) |
| `GIF` w `FILE_TYPES` | akceptowalne (`turn.gif`, serwowany z tymi samymi nagłówkami co PNG) |

### 1.3. Uwagi niekrytyczne (do zgłoszenia autorowi, nie blokują)

| ID | Uwaga | Skutek | Propozycja (wymaga decyzji, niezatwierdzona) |
|---|---|---|---|
| N1 | Każde zadanie model3d zostawia `anchors-<stamp>.json` z absolutnymi ścieżkami tej maszyny w `assets/pixel-uploads/` (`startJob`, `pixel-studio.ts`); nikt go nie sprząta, katalog nie jest w `.gitignore` PixelArt | śmieci w `git status` projektu gry, ścieżki maszyny w repo, jeśli ktoś zrobi `git add -A` | pisać do katalogu zadania lub tmp (PixelForge i tak kopiuje do `inputs/`) albo dopisać ignore |
| N2 | `POST jobs` dla model3d trzyma żądanie do 300 s (`MODEL3D_CREATE_MS`); po przekroczeniu 409, ale proces workera dalej działa i może utworzyć zadanie później | „błąd”, a potem zadanie w Bibliotece; ten sam wzorzec istniał przy 30 s, teraz okno 10x dłuższe | komunikat 409 z prośbą o odświeżenie Biblioteki albo zabicie workera przy timeout |
| N3 | `GET styles` i `GET model3d/templates` uruchamiają Pythona PixelForge także na hostowanym kokpicie; błędy nie są cache'owane, więc przy awarii każde odświeżenie to nowy proces (timeout 30 s) | koszt CPU, nie bezpieczeństwo (uruchamiana jest tylko skonfigurowana instalacja) | cache'ować też błąd przez 15 s |
| N4 | `POST model3d/fit` bez limitu równoległości (każdy do 120 s) | lokalnie mało istotne | opcjonalnie 1 fit naraz na projekt |
| N5 | Brak wpisu w [changes.md](changes.md) (dziennik zmian forka) | niespójność dokumentacji | dopisać przed scaleniem |
| N6 | Dowody autora z `npx vitest` (AGENTS.md: tylko `npm test`) | słabsza wiarygodność dowodu | powtórzyć przez `npm test` (B1) |

## 2. Zgodność z `skorowidny/main` i 0.19

- `origin/skorowidny/main` (`7609f81d`) jest przodkiem `0e66b680`: scalenie to **fast-forward**, bez konfliktów.
  Uwaga: lokalny ref `skorowidny/main` w tej kopii jest nieświeży (`86f65630`); porównywać z `origin/skorowidny/main`.
- Wersja pakietów bez zmian: `0.19.0`. Różnica względem wdrożonego `86f65630`: 2 commity testowe (`cfe43b8c`,
  `7609f81d`) + 2 commity Pixel Studio.
- Brak gałęzi `origin/release/v*` w tym repo: decyzja backportowa nie dotyczy.
- Kontrakt addytywny: nowa wartość `model3d` w `pixelJobToolSchema`, nowe opcjonalne pola `outputs.turn/hero_compare/mesh/fit`,
  opcjonalny `style`; `palette` przyjmuje dowolną nazwę presetu **tylko** ze stylem (superRefine). Stare żądania
  przechodzą bez zmian.
- Wsteczna zgodność danych przy rollbacku: starsza wersja (`listJobs`) pomija `job.json` z `tool: model3d` jako
  „job.json is not valid” w `problems` — Biblioteka działa dalej, zadania model3d są niewidoczne, pliki zostają.

## 3. Kolejność i kroki instalacji

Zasada z planu PixelArt potwierdzona: **najpierw PixelForge, potem cezar.** Dotyczy to także samego pola Styl:
lokalna kopia PixelArt (`/home/vix/ai-projects/PixelArt_Skorowid_Games`, to ona jest „home” w
`~/.local/share/skorowidny-cezar/pixel-studio.json`) jest na `main` `b82bc1e74`, **376 commitów za `origin/main`**
i jej `jobcli.py` nie ma jeszcze podkomendy `styles` (jest na `origin/main`, linia 494).

### 3.1. Ta maszyna (WSL, `cezar.service`, port 4322)

| # | Krok | Kto / warunek |
|---|---|---|
| 0 | B1, B2 z §5 zielone; zatwierdzenie właściciela; okno restartu (restart przerywa działające zadania, także tę konsultację i root `6f9d7d69`) | właściciel |
| 1 | PixelArt: scalenie `pc/pixelforge-model3d` → `main` wg procesu tego projektu (plan PixelArt §1 krok 1) | root PixelArt |
| 2 | Lokalna kopia PixelArt: `git pull --ff-only` (brak lokalnych commitów; tylko nieśledzone `assets/jobs/*`, nie kolidują) | właściciel/root |
| 3 | `cd tools/pixelforge/renderer3d && npm ci` (three 0.187.0, playwright-core 1.65.1) | j.w. |
| 4 | Sprawdzenie: `.venv/bin/python -c "from pixelforge.model3d.render import renderer_ready; print(renderer_ready())"` → `None`; `jobcli --json styles list` i `jobcli --json model3d templates` (7 szablonów). Chromium: `~/.cache/ms-playwright/chromium_headless_shell-1248` jest obecny | j.w. |
| 5 | skorowidny-cezar: fast-forward `skorowidny/main` do `0e66b680` (lub nowszego z poprawkami N1–N5), push | właściciel skorowidny-cezar (Guard) |
| 6 | Release jak dotychczas: `npm ci` (lockfile doda three/@types/three do `packages/web`), `npm run build`, `npm pack -w @open-mercato/cezar`, nowy katalog `~/.local/share/skorowidny-cezar/releases/<sha>` (`package.json` z `file:open-mercato-cezar-0.19.0.tgz`, `npm ci`, `SOURCE_SHA`) | j.w. |
| 7 | Kopia `cezar-local` jako `cezar-local.before-<sha>`, podmiana ścieżki release w `~/.local/bin/cezar-local`, `systemctl --user restart cezar.service`, health 200, wpis w `deployments.log`, skrypt `rollback-to-86f65630.sh` (wzór: `rollback-to-2fba90da.sh`) | j.w., w oknie z kroku 0 |
| 8 | Weryfikacja wg planu PixelArt §4 (sedan, `qa.part_drift_max_px` ≤ 2, Biblioteka: tabela dryfu, `turn.gif`, hero/render/final) + pole Styl w Generate | właściciel/root |

`node` musi być na PATH procesu workera (`renderer_ready` sprawdza `shutil.which("node")`); `cezar-local` ładuje nvm,
więc worker dziedziczy PATH — warunek spełniony lokalnie.

### 3.2. Skorowidny cezar na VM (`vm-cezar`, host `frrvaiorchestrator`)

Stan (odczyt przez ssh): `cezar.service` aktywny, wdrożone `86f65630` (własna procedura z backupem i
`deploy-skorowidny-<sha>.result.json`); **Pixel Studio nie jest skonfigurowane** (brak `pixel-studio.json`); kopia
PixelArt na `a471a592b` (daleko za `origin/main`, czysta); Chromium 1248 i headless shell są; `node` nie ma na PATH
nieinteraktywnej powłoki.

Wniosek: na VM wystarczy wdrożyć nowy release cezara tą samą procedurą co zawsze — bez PixelForge nie zmienia to
niczego dla użytkownika (trasy zwracają pustą listę z przyczyną). Jeśli Pixel Studio ma działać na VM, to osobny,
późniejszy krok: aktualizacja PixelArt, `.venv`, `npm ci` w renderer3d, `node` na PATH usługi, potem Settings →
Pixel Studio. To wymaga decyzji właściciela (Q-PSI-2).

## 4. Utrzymanie

- **Źródło prawdy to PixelForge CLI** (`jobcli --json styles list`, `model3d templates`, `model3d fit`, `create`).
  Pixel Studio tylko parsuje i waliduje; zmiana formatu po stronie PixelForge łamie kokpit bez błędu kompilacji.
- Sprzężenia do pilnowania przy każdej zmianie PixelForge: nazwy flag w `WORKER` (`per-canvas`, `paint-over`,
  `key-color`, `--hero`, `--poses`), schematy `pixelforge.anchors/1` i `pixelforge.mesh/1`, kształt listy szablonów
  (`anchors`/`anchor_names`, `poses` lista lub mapa), wybory `perCanvas` (1/2/4/6/8), `headings` (8/16/32),
  `pose` (`idle/walk/run/shoot`), wersja three (0.187.0 w obu repo — trzymać równo, inaczej podgląd i render różnią się).
- Propozycja (niezatwierdzona): PixelForge zwraca w `--json` pole `schema`/wersję listingu, a Pixel Studio odrzuca
  nieznaną wersję z czytelnym błędem; do tego test kontraktowy w PixelArt, który przechowuje przykładowe wyjście
  `styles list`/`model3d templates` jako fixture używaną też przez `pixel-studio-model3d.test.ts`.
- Tryb degradacji jest dobry: starszy PixelForge → pusta lista z powodem, a `POST jobs` z model3d/stylem → 400 zanim
  worker ruszy. Kolejność „PixelForge pierwszy” jest więc zalecana, ale odwrotna nie psuje istniejących narzędzi.
- Aktualizacje upstream cezara: zmiany są w plikach forka (`pixel-studio*`) i jednym bloku `server.ts`; konflikt
  możliwy tylko w importach i łańcuchu tras `server.ts` (patrz [upstream-maintenance.md](upstream-maintenance.md)).

## 5. Ryzyka, bramki i rollback

### 5.1. Bramki przed instalacją

| ID | Bramka | Status |
|---|---|---|
| B1 | Na czystym checkout `0e66b680`: `npm ci`, `npm run typecheck`, `npm test`, `npm run test:unit`, `npm run build`, `npm run test:package`; porównać porażki z bazą `7609f81d` (znane: `agents-section`, `settings` — [changes.md](changes.md)) | otwarte |
| B2 | `PIXELFORGE_TEST_PKG` (i ścieżka Pythona) wskazujące checkout `pc/pixelforge-model3d` z `npm ci` w renderer3d: 7 dziś pomijanych testów PASS | otwarte |
| B3 | PixelForge zaktualizowany na tej maszynie (§3.1 kroki 1–4) przed restartem cezara | otwarte |

### 5.2. Ryzyka

| Ryzyko | Skutek | Odpowiedź |
|---|---|---|
| Restart `cezar.service` | przerywa wszystkie działające zadania na obu projektach | okno wybiera właściciel; health-check i `deployments.log` jak dotąd |
| Cezar przed PixelForge | pole Styl puste z błędem, model3d 400; reszta narzędzi działa | kolejność §3 |
| Mało miejsca na dysku (`/` 90% zajęte, 36 GB wolne) | `npm ci` + build + nowy release (~46 MB) zmieszczą się, ale zapas jest mały | sprawdzić `df -h` przed krokiem 6 |
| N2 (orphan job po 409) | mylący komunikat przy wolnym renderze | odświeżyć Bibliotekę; poprawka później |
| Jakość domalowania (paint-over) niesprawdzona | wygląd nieznany | plan PixelArt §4 krok 5 przed produkcją |

### 5.3. Rollback

- cezar: `cezar-local.before-<sha>` / sed na `releases/86f65630`, `systemctl --user restart cezar.service`, health 200,
  wpis w `deployments.log` (gotowy wzór `rollback-to-2fba90da.sh`); katalog `releases/86f65630` istnieje.
  Ewentualnie `git revert` na `skorowidny/main` — przy fast-forward wystarczy revert 2 commitów.
- Dane: brak migracji; zadania model3d pozostają jako pliki, starsza wersja je pomija (§2).
- PixelForge: `git revert -m 1 <merge>` na `main` PixelArt (plan PixelArt §6).

## 6. Pytania do właściciela

| ID | Pytanie | Priorytet |
|---|---|---|
| Q-PSI-1 | Scalić `feat/pixel-studio-model3d` od razu (zawiera styles), czy najpierw samo `feat/pixel-studio-styles`? Rekomendacja: razem, jeden restart. | BLOCKING dla kroku 5 |
| Q-PSI-2 | Czy Pixel Studio ma działać także na VM (wymaga konfiguracji PixelForge tam), czy na VM tylko release cezara? | NON-BLOCKING |
| Q-PSI-3 | Poprawić N1–N5 przed scaleniem, czy jako osobny slice po instalacji? Rekomendacja: N1 i N5 przed, reszta po. | NON-BLOCKING |
| Q-PSI-4 | Okno restartu `cezar.service`. | BLOCKING dla kroku 7 |

## 7. Decyzje właściciela i stan na 2026-12-03

Odpowiedzi właściciela z 2026-12-03, zestawione ze stanem odczytanym tego samego dnia (git, `deployments.log`, ssh `vm-cezar`).

| ID | Decyzja | Stan | Dowód |
|---|---|---|---|
| Q-PSI-1 | scalić razem przez `feat/pixel-studio-model3d` | wykonane (zanim padła odpowiedź) | `0e66b680` jest przodkiem `origin/skorowidny/main` `73e21599` (15 commitów od `7609f81d`) |
| Q-PSI-3 | wszystkie N1–N5 poprawić przed scaleniem | wykonane | `3ca91c8a` „review N1-N5 - temp anchors, stop timed-out worker, cache failures, one fit per project”, do tego `863dc4b0` i `5301e48e` (zatrzymanie całego drzewa procesów po timeout); wpis w `changes.md` |
| Q-PSI-4 | restart po zakończeniu zadań | wykonane lokalnie | `deployments.log`: `2026-12-01T09:42 switch to 5c1a5621: health=200`; `cezar-local` wskazuje dziś `releases/73e21599`, ale w `deployments.log` nie ma wpisu o tym przełączeniu; health 200 |
| Q-PSI-2 | pełne Pixel Studio na VM | częściowo | VM: wdrożone `5c1a5621` (VERIFIED 2026-12-01), `pixel-studio.json` wskazuje kopię PixelArt, katalog `pixelforge/model3d` jest, `node` v24.21.0 jest na PATH usługi, Chromium 1248 jest; **brak `renderer3d/node_modules`** (nikt nie uruchomił `npm ci`) |

Bramka B3 jest spełniona lokalnie: PixelArt `main` `7c2ae2161` ma `model3d`, a `renderer3d/node_modules/three` jest zainstalowane.
Bramek B1/B2 nie powtarzałem w tym przeglądzie.

Co zostało do Q-PSI-2 (instalacja na innej maszynie, wymaga zgody właściciela):
1. `cd ~/ai-projects/PixelArt_Skorowid_Games/tools/pixelforge/renderer3d && npm ci`.
2. `.venv/bin/python -c "from pixelforge.model3d.render import renderer_ready; print(renderer_ready())"` → `None`.
3. Opcjonalnie wdrożyć na VM `73e21599` (teraz jest tam `5c1a5621`; różnica to dwa commity Pixel Studio z 2026-12-02). Standardową procedurą VM, w oknie bez działających zadań.
4. Weryfikacja według planu PixelArt §4 (sedan, dryf ≤ 2 px).

Lokalnie do uzupełnienia jest tylko wpis `switch to 73e21599` w `deployments.log`.
