# dryf

PWA na iPhone'a: zdjęcie zegarka → automatyczny odczyt godziny → odchyłka, chód, zmienność.
**Plan, decyzje i kryteria akceptacji: [`docs/plan.md`](docs/plan.md)** — przy zmianie decyzji aktualizuj plan w tym samym commicie.

## Zasady

- **Algorytm odczytu najpierw na PC**, na zdjęciach z `tests/fixtures` (zdjęcie + czas telefonu + prawdziwy odczyt);
  fixtures są testami regresji. Do aplikacji trafia to, co przechodzi `npm run eval`.
- Ten sam kod odczytu (TypeScript, bez zależności od DOM) działa w Node i w Web Workerze.
- Dane użytkownika zostają na telefonie (IndexedDB). Żadnego serwera ani klucza API w v1.
- Zdjęcia w `tests/fixtures` bez metadanych EXIF (GPS!) — czyścić przed commitem.
- Nie zgadujemy zachowania iOS/Safari (aparat, uprawnienia, przechowywanie): sprawdzamy na telefonie i zapisujemy
  wynik w planie z datą.

## Pułapki

- 28 800 bph = 8 tików/s, 21 600 bph = 6 tików/s; kwarc skacze co 1 s.
- Artefakty Claude nie dostają aparatu na żywo (`getUserMedia` zablokowane w ramce) — dlatego własna PWA.
