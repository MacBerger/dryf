# dryf

PWA na iPhone'a: zdjęcie zegarka → automatyczny odczyt godziny → odchyłka, chód, zmienność.
**Plan, decyzje i kryteria akceptacji: [`docs/plan.md`](docs/plan.md)** — przy zmianie decyzji aktualizuj plan w tym samym commicie.

## Zasady

- **Algorytm odczytu (`src/dial/read.ts`) najpierw na PC**: `npm run eval` na zdjęciach z `tests/fixtures`. Do aplikacji
  trafia tylko zmiana, która nie pogarsza ani liczby dobrych odczytów, ani liczby błędnych wśród „pewnych”.
  Sprawdzaj też inne kadry: `SEED=77 npm run eval`.
- Repo jest **publiczne**, a zdjęcia testowe prywatne: zostają tylko lokalnie (`.gitignore`), z wzorcami w `truth.json`.
- Ten sam kod odczytu (TypeScript, bez zależności od DOM) działa w Node i w Web Workerze.
- Dane użytkownika zostają na telefonie (IndexedDB). Żadnego serwera ani klucza API w v1.
- Zdjęcia w `tests/fixtures` bez metadanych EXIF (GPS!) — czyścić od razu przy dodawaniu.
- Nie zgadujemy zachowania iOS/Safari (aparat, uprawnienia, przechowywanie): sprawdzamy na telefonie i zapisujemy
  wynik w planie z datą.

## Pułapki

- Czasu telefonu nie używaj do odgadywania godziny ani minuty: zegarek mógł stanąć.
- Wzorzec minuty mierz na wyprostowanej tarczy, nie na oko — pochylone zdjęcie łatwo myli o minutę.
- 28 800 bph = 8 tików/s, 21 600 bph = 6 tików/s; kwarc skacze co 1 s.
- Artefakty Claude nie dostają aparatu na żywo (`getUserMedia` zablokowane w ramce) — dlatego własna PWA.
