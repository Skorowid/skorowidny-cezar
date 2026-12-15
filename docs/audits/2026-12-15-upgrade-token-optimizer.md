# Aktualizacja funkcjonalna i optymalizacja kontekstu

Autor: Skorowid. Wersja: 1. Data: 2026-12-15. Status: zweryfikowane na gałęzi zadania; bez wdrożenia.

## Wynik i zakres

Sprawdzony kod: `234f082b71f7209ee15cc7f820a3c0f869079f4d`, gałąź `cez/2ed780d8`. Początek zadania: `b5207450`.

Najnowsze opublikowane wydanie **serwera**, sprawdzone przez [GitHub Releases](https://github.com/open-mercato/cezar/releases/tag/v0.20.0) oraz `git ls-remote --tags https://github.com/open-mercato/cezar.git 'refs/tags/v0.*'`, to **0.20.0**, SHA `2e6b2fd53c779f03d99cb81ffe0c579a53102ae3`. Wydania desktopowej powłoki mają osobną numerację.

Fork ma bazę 0.19.0. Pełne 0.20.0 było wcześniej scalone (`e7ce920c`) i cofnięte (`90c72ca9`); historia forka dokumentuje utratę wglądu w podzadania jako powód cofnięcia. Zwykły kolejny merge nie przywróciłby cofniętych zmian. W tym zadaniu wykonano **selektywną integrację funkcjonalną**, zachowując cockpit dispatchu. Nie przedstawiamy jej jako pełnej aktualizacji do 0.20.0.

| Przyjęte źródło upstream | Zachowanie |
| --- | --- |
| `9cbdd8882b6be38936cb37e205d6fd26db2211fc` | Monitoring nie uruchamia modelu, jeśli PR się nie zmienił; zmiana, błąd odczytu i okresowy fallback nadal budzą zadanie. |
| `8653bb5c28d9e12482cc42e1074fca94bf0ef732` | `task create --account`, dziedziczenie konta tylko dla zgodnego runnera, walidacja jawnego konta w API. |
| `aa35e8366477645114063b5ebb92999c1ac77c10` | `init` tworzy przykłady wyłącznie, bez nadpisywania istniejących plików i dowiązań. |
| `02722e113b5aa6f130cbec2c751ac10d6552847e` | Odczyt i zapis launch key używają przypiętych deskryptorów plików. |

Backport: `9c8508c7`, merge: `021cf22b`. Zachowano forkowy komunikat respektujący jawne pauzy oraz mechanizmy supervision/dispose. Konflikty dokumentacji połączono bez przywracania opisu nieprzyjętych Managers. Nie przejęto historycznych raportów testów upstreamu jako własnych wyników. `fork/upstream.json` zapisuje źródła i nadal wskazuje bazę 0.19.0.

Nie przywrócono telemetrii zewnętrznej, star-count ani automatycznych aktualizacji skilli. Przeszukanie runtime TS/TSX serwera, kontraktu i web dla `stats.openmercato.cloud`, `x-cezar-sid`, `/api/v1/telemetry`, `skills-update`, `star-count`: brak dopasowań. Lokalne dane CPU/RAM pozostają jak wcześniej. To kontrola kodu w tym zakresie, nie audyt całego ruchu sieciowego zależności.

## Optymalizator tokenów

Dwa mechanizmy:

1. Monitoring PR z upstreamu usuwa zbędne wywołania modelu. Pięć kolejnych cichych sprawdzeń jest bez tury modelu, następny tick budzi go mimo braku zmiany. Sprawdzenia wliczają się do dotychczasowego limitu; błąd lub timeout sondy przywraca zwykłe wybudzenie.
2. Nowe `cezar context 'symbol lub plik' --max-chars 4000` daje mapę nawigacyjną: pliki, eksportowane nazwy, importy, bezpośredni importerzy i numery linii. Agent dostaje wskazówkę użycia we wspólnych instrukcjach; następnie powinien czytać wskazane źródło.

Biblioteka i adapter: dziecko `720db1dc`, commit `20aaaaed`; sprawdzono jego diff i ponownie uruchomiono testy przed merge `bb9e7817`. Integracja CLI, help i instrukcji: `234f082b`.

[Graphify](https://graphify.com/) było inspiracją dla wyszukiwania kontekstu w strukturze kodu. Nie instalowano Graphify ani jego usługi. Własne rozwiązanie używa istniejącego stosu Node, bez uploadów, modelu, embeddings, telemetrii, nowych zależności i modyfikacji konfiguracji agentów. Nie ucina rozmowy, instrukcji ani wyników narzędzi.

Ograniczenia: TS/JS, analiza leksykalna zamiast semantycznego grafu; tylko pliki śledzone przez Git, bieżąca zawartość worktree; maksymalnie 1000 kandydatów, 256 KiB na plik, 8 MiB wejścia. Pomijane są dowiązania, pliki binarne i znane katalogi generowane. Brak trwałego indeksu, rozwiązywania aliasów oraz gwarancji kompletności. `run.ts` jest większy niż limit i nie jest indeksowany. Brak wyniku nie dowodzi braku symbolu. Domyślny budżet wyjścia to 8000 znaków, dopuszczalne 1000–16000. Szczegóły: `docs/skorowidny-cezar/context-optimizer.md`.

Próba na tej gałęzi: `context fetchPrWatchFingerprint --max-chars 4000` — 888 przeanalizowanych plików, 8 388 596 bajtów, 112 pominiętych, skan ograniczony. Wynik zawiera `packages/cezar/src/server/forge/github.ts` i `fetchPrWatchFingerprint :1632`; 3952 znaki, szacunek `characters/4` = 988. Odpowiedź oznacza ucięcie wyniku. Nie jest to pomiar tokenizera ani oszczędności rachunku; nie wykonano porównawczych płatnych zadań.

## Weryfikacja

Testy wykonywano z oczyszczonym środowiskiem (`env -i`, HOME/PATH/USER, `TMPDIR=/tmp`), limitem czasu i 1 workerem (pierwsza próba: 2), `NODE_OPTIONS=--max-old-space-size=4096`. Użyto już dostępnych zależności; lokalne symlinki workspace kierowały do pakietów badanego worktree. Nie wykonywano czystego `npm ci` ani instalacji oprogramowania.

| Sprawdzenie | Wynik |
| --- | --- |
| Pierwszy zestaw: init, launch-key, GitHub forge, dispatch API/engine, PR watch | 288/289 PASS; 1 timeout hooka sprzątania dispatch-engine. |
| Consumers: dispatch-engine, monitoring-exit, non-final-monitoring, PR watch, task-cli, prompts, system-prompt, contract-parity.dispatch | 131/132 PASS; wcześniejszy przypadek dispatch przeszedł, nowy timeout w **beforeEach** non-final-monitoring. |
| Powtórka całego non-final-monitoring + autonomous-nudge + web task-tree i editor-dispatch-row | 56/56 PASS, bez zmian testów i limitów. |
| Po merge backportu: init, launch-key, dispatch API, PR watch | 32/32 PASS. |
| Testy dziecka powtórzone przez rodzica na `20aaaaed` | 17/17 PASS. |
| Po integracji: context-map/CLI, handoff, resource-instructions, system-prompt, typed-bodies, contract-parity.dispatch | 76/76 PASS. |
| `python3 -m unittest discover -s fork/tools -p test_upstream_report.py -v` | 11/11 PASS. |
| `npm run typecheck` po integracji | PASS: prebuild serwera, contract, api-client, server z testami, web, release. |
| `npm run build` | PASS: serwer + web + check:pack; paczka zawiera 1312 plików, 185 web/dist, 4 skills. |
| Zbudowany `dist/index.js`, izolowane repozytorium w /tmp | PASS: lookup, aktualny niezacommitowany plik, miss, limit wyjścia, błędne argumenty, help komendy/globalny, init nie nadpisuje treści. Nie uruchomiono serwera ani agenta. |
| `git diff --check` | PASS. |

**Dowód regresji:** czasowo przywrócono `run.ts` z `a079a664`, pozostawiając nowe testy. `observes a pending PR` i `a child inherits the parent` oba FAIL (2/2). Przywrócono poprawiony plik; oba przypadki przechodzą w zestawach powyżej. Testy strażnicze nie zostały osłabione.

Dwa timeouty hooków odnotowano zamiast ukrywać; powtórki były zielone. Nie ustalono jednoznacznej przyczyny opóźnień na współdzielonej maszynie. Build zgłasza zwykłe ostrzeżenia wielkości chunków, npm ostrzeżenie istniejącej konfiguracji użytkownika; exit code 0.

Nie uruchamiano pełnej wielotysięcznej suity, instalacyjnego `test:package` (instaluje paczkę i zależności), testów przeglądarkowych ani prawdziwych dostawców modeli. Monitoring GitHuba sprawdzono przez testy z kontrolowanym transportem; nie mierzy to działania płatnej sesji ani aktualnego zdalnego PR. `check:pack` sprawdza zawartość, nie zastępuje testu instalacji.

## Stan końcowy

Kod i scalenia są na gałęzi zadania `cez/2ed780d8`. Nie scalano do gałęzi bazowej, nie wykonywano push i nie zmieniano uruchomionej usługi. Dostarczenie kodu nie oznacza wdrożenia: działający cockpit uzyska nową komendę i zachowania dopiero po osobno autoryzowanym wdrożeniu tej gałęzi.

Kontrola procesów przed zamknięciem: 0 pozostałych procesów testów/builda tego zadania.
