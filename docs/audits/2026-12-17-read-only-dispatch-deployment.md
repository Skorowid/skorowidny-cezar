# Wdrożenie c5f02e9b: dispatch tylko do odczytu

Autor: Skorowid. Wersja: 1. Data: 2026-12-17. Status: wdrożone i zweryfikowane.

Zlecenie właściciela: wrzucić wdrożony stan na `skorowidny/main` i wdrożyć zaległe zmiany. Spec: `.ai/specs/2026-12-10-read-only-dispatch.md`.

## Zakres

- `73e21599` → `c389f1f2` → `c5f02e9b` na `skorowidny/main`, fast-forward.
- `cez task create --read-only --runner claude` (przeniesione z niezacommitowanego `cezar-child-queue-0873c640`).
- Poprawka z przeglądu: po limicie takie dziecko nie przechodzi na innego dostawcę, tylko czeka na reset.
- Cztery naruszenia design-guardian w Pixel Studio, które blokowały CI.

## Weryfikacja

- CI na `c5f02e9b` (run 50102529433): wszystkie zadania PASS.
- Lokalnie: typecheck, build, test:unit 50/50, test:package 34/34.
- Pełna suita lokalnie przy dużym obciążeniu: 37 FAIL; po powtórzeniu tych plików zostało 6 (checkout, git-changes, git, open-in-app). Przypisane środowisku (git config, git 2.30, WSL), bo zmiana nie dotyka tych plików, a w CI przechodzą.
- Nowe testy czerwone bez poprawek, zielone z nimi.
- Prawdziwy Claude 2.1.347 z flagami tego trybu: dostępne tylko Read, Grep, Glob.
- Nie było osobnego review przez drugiego agenta.

## Wdrożenie

Jednostka `cez-deploy-c5f02e9b` czekała na brak aktywnych zadań. Przełączenie 2026-12-17 19:56:30 CET, bez rollbacku. Po restarcie: PID 1017176 z `releases/c5f02e9b`, HTTP 200 dla health, strony głównej i runs.
Powrót: skopiować `~/.local/share/skorowidny-cezar/cezar-local.before-c5f02e9b` na `~/.local/bin/cezar-local` i zrestartować `cezar.service`.

## Niewdrożone

- `b126760e` (Forma 2D): zainstalowany PixelForge nie ma modułu `pixelforge.forma2d`.
- `bd677fd2` (SDXL): wstrzymane przez właściciela według opisu commita.
