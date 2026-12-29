# Plan aplikacji dryf

Decyzje użytkownika (2026-12-17 i późniejsze doprecyzowanie): **aplikacja webowa (PWA) na iPhone'a**, nie natywna
(komputer to Linux, bez Xcode) i nie artefakt Claude (ramka artefaktu blokuje `getUserMedia`, czyli podgląd z aparatu
na żywo). Pierwsza wersja obsługuje zegarki **Seiko**. Publiczne repozytorium jest akceptowalne. Dane nie będą
łączone z atomwinderem. Zdjęcia użytkownika nie trafiają do publicznych fixtures bez osobnej zgody.

## Cel

Jak WatchTracker/Toolwatch, ale bez stukania w ekran w chwili, gdy sekundnik mija 12: **robisz zdjęcie zegarka,
aplikacja sama odczytuje, którą godzinę on pokazuje**, porównuje z dokładnym czasem telefonu i zapisuje odchyłkę.
Z kolejnych zdjęć liczy chód (s/dobę), jego zmienność i resztę statystyk.

Przepływ: uruchamiasz → od razu podgląd z aparatu → zdjęcie → po ~1 s wynik („+3,4 s”) z narysowanymi
wskazówkami → zapis → wykres.

## Kryteria akceptacji v1

- [ ] Ikona na ekranie głównym iPhone'a; po uruchomieniu od razu podgląd z aparatu (bez dodatkowego tapnięcia,
      poza jednorazową zgodą na aparat).
- [ ] Odczyt automatyczny: na zbiorze testowym (`tests/fixtures`) mediana błędu ≤ 0,3 s, ≥ 90 % zdjęć bez poprawek.
- [ ] Gdy odczyt jest niepewny: wynik oznaczony, a poprawka ręczna (przeciągnięcie sekundnika / ±minuta) zajmuje < 5 s.
- [ ] Wykres odchyłki w czasie z prostą trendu; chód w s/dobę, odchylenie standardowe chodu dobowego, liczba pomiarów.
- [ ] „Ustawiłem zegarek” zaczyna nową serię (skok odchyłki nie psuje chodu); poprzednie serie można przejrzeć.
- [ ] Kilka zegarków (nazwa, typ: automat/kwarc, bph opcjonalnie).
- [ ] Dane zostają na telefonie; eksport i import JSON (kopia zapasowa).
- [ ] Działa offline (service worker).

Poza zakresem v1: synchronizacja między urządzeniami, konto, chmura, odczyt z timegraphera/dźwięku, chronografy
i komplikacje (data i małe tarcze mają tylko nie przeszkadzać).

## Platforma i hosting

- **PWA, statyczna**, cały odczyt na telefonie (JS + Canvas w Web Workerze). Bez serwera i bez klucza API.
- Hosting: **GitHub Pages** z repo `MacBerger/dryf` (HTTPS jest wymagany do aparatu). Publiczne repo jest
  zaakceptowane; kod jest publiczny, dane nie (żyją tylko w przeglądarce telefonu).
- Narzędzia: Vite + TypeScript, bez frameworka UI. Wykresy: uPlot (mały, szybki). Testy odczytu: `npm run eval` w Node.
- Przechowywanie: IndexedDB. W PWA z ekranu głównego iOS nie czyści danych tak jak w zwykłym Safari, ale i tak
  `navigator.storage.persist()` + eksport JSON jako kopia. Rozważyć później opcjonalną kopię na macboxa.

## Czas odniesienia

- Chwila zdjęcia = klatka z `getUserMedia` złapana w `requestVideoFrameCallback` (ma `captureTime` /
  `expectedDisplayTime`); zapisujemy `Date.now()` pomniejszone o wiek klatki (`performance.now() - captureTime`), bo
  `performance.timeOrigin` może rozjechać się z zegarem po uśpieniu telefonu. Bez EXIF, bez okna „Użyj zdjęcia”.
- Zegar iPhone'a synchronizuje się z serwerami Apple; błąd rzędu dziesiątek–setek ms. Do mierzenia s/dobę wystarczy.
  **Do sprawdzenia w spike'u:** porównanie z time.is / NTP i opóźnienie klatki względem `Date.now()`.
- Opcja v2: własny pomiar przesunięcia zegara telefonu względem serwera HTTP (nagłówek `Date` ma rozdzielczość 1 s —
  słabe; lepiej któreś API czasu z ms, jeśli działa CORS).

## Odczyt tarczy (sedno projektu)

Zasada z atomwindera: **algorytm najpierw na PC na nagranych zdjęciach**, zdjęcia = testy regresji. Ten sam kod TS
(`src/dial/read.ts`) działa w Node (`npm run eval`, dekodowanie przez `sharp`) i w przeglądarce (Worker).

1. **Kadr z prowadnicą.** Okrąg i „12” u góry. Użytkownik wpasowuje w okrąg **cały zegarek z bezelem**, nie samą tarczę,
   więc prowadnica daje tylko przybliżony środek i obrót — nigdy skalę.
2. **Środek z grubsza.** Krawędzie współśrodkowych pierścieni (bezel, brzeg tarczy) wskazują wspólny środek.
3. **Płaszczyzna tarczy.** Wewnętrzne końce 12 indeksów godzinowych (jasne, w równej odległości, co 30°) → przekształcenie
   afiniczne: środek, skala, obrót i pochylenie naraz. Bezel jest obrotowy i ma własne znaczniki co 30°, dlatego liczy się
   pierścień najbardziej wewnętrzny. Dalej wszystko jest w jednostkach promienia tego pierścienia.
4. **Godzinowa i minutowa.** Szukane wewnątrz pierścienia: jasny pas z ciemniejszą krawędzią po obu stronach. Luma jest
   jednolita, a okienko daty i logo nie — to je odróżnia. Parę wybiera zgodność kątów (godzinowa = 1/12 minutowej)
   z tolerancją kilku stopni, bo godzinowa bywa krzywo osadzona.
5. **Sekundnik.** Cienka linia przez pierścień indeksów plus szeroka przeciwwaga po drugiej stronie. Miejsca zasłonięte przez
   inne wskazówki i krawędzie indeksów nie są dowodem ani za, ani przeciw. Kąt z dopasowania, nie z maksimum.
6. **Złożenie czasu.** Sekundy z sekundnika, minuta z minutowej uzgodniona z sekundami, godzina z godzinowej.
   **Czas telefonu nie bierze udziału w odczycie**: zegarek mógł stanąć (2026-12-27 pokazywał 10:38 o 12:25).
7. **Pewność.** Iloczyn: liczba trafionych indeksów, wyraźność wskazówek, ich zgodność, przewaga sekundnika nad następnym
   kandydatem, jednoznaczność minuty. ≥ 0,65 — odczyt; 0,3–0,65 — odczyt z ostrzeżeniem; niżej — puste pole.

Pułapki do pamiętania:
- Automat 28 800 bph = 8 tików/s (krok 0,125 s), 21 600 bph = 6 tików/s; kwarc skacze co 1 s (błąd ±0,5 s, chyba że
  wpisze się fazę). Odczyt „w trakcie skoku” nie ma znaczenia przy płynnym sekundniku.
- Odblaski szkła, ciemne tarcze z ciemnymi wskazówkami, lume, tarcze szkieletowe, sekundnik na małej tarczy (v2).
- Paralaksa sekundnika nad tarczą przy pochylonym telefonie — kolejny powód, by trzymać telefon prosto.

## Statystyki

- Seria = pomiary między ustawieniami zegarka. Chód = nachylenie regresji liniowej odchyłki od czasu (s/dobę).
  Każda seria ma osobny chód, zmienność i wykres; nie łączymy ich w jedną średnią (2026-12-29).
- Chód odcinkowy między kolejnymi pomiarami (s/d), jego średnia i odchylenie standardowe = zmienność.
- Reszty od prostej, najlepszy/najgorszy dzień, prognoza „za 7 dni będzie +12 s”.
- Ostrzeżenie, gdy dwa pomiary są bliżej niż ~6 h (chód z nich jest głównie szumem odczytu).
- v2: etykiety warunków (na ręce / noc tarczą do góry / koronką w dół / w atomwinderze) i chód osobno dla każdej —
  przydatne do strojenia atomwindera.

## Ekrany

1. **Aparat** (start): pełny ekran, prowadnica, migawka; na górze wybrany zegarek i ostatnia odchyłka.
2. **Wynik**: duża odchyłka, wycinek zdjęcia z narysowanymi wskazówkami, „Popraw” / „Usuń” (zapis od razu, bez
   „Zapisz”). Miniaturka tarczy (~200 px JPEG) zostaje przy pomiarze do późniejszego sprawdzenia.
3. **Wykres**: odchyłka w czasie + trend, kafle chód / zmienność / liczba pomiarów, lista pomiarów, „Ustawiłem zegarek”.
   Dotyczy bieżącej serii; niżej lista poprzednich (daty, liczba pomiarów, chód), każdą można otworzyć w tym samym widoku.
4. **Zegarki**: lista, dodaj/zmień, eksport/import.

## Etapy

0. **Spike (1 wieczór).** Pusta PWA na GitHub Pages: aparat w trybie z ekranu głównego, czy iOS pamięta zgodę,
   `requestVideoFrameCallback` i jakość klatki (rozdzielczość, autofokus z bliska). Przy okazji zebrać
   **30–50 zdjęć** swoich zegarków z czasem telefonu → `tests/fixtures` (+ ręcznie wpisany prawdziwy odczyt).
1. **Algorytm na PC**: kroki 2–8 w `src/dial/`, testy na fixtures, raport błędów (`npm run eval`).
2. **MVP aplikacji**: aparat → odczyt w Workerze → wynik → zapis w IndexedDB → wykres.
3. **Statystyki i serie**, kilka zegarków, eksport/import, offline.
4. **Dopieszczanie**: automatyczna migawka, gdy tarcza stabilna i w prowadnicy; etykiety warunków; poprawka ręczna;
   ewentualna kopia na macboxa.

## Stan wdrożenia

- Publiczne repozytorium: `https://github.com/MacBerger/dryf`.
- Pierwsze MVP obejmuje aparat, lokalny odczyt wskazówek z możliwością korekty, zapis IndexedDB, historię,
  statystyki, kilka zegarków, kopię JSON i tryb offline.
- Odczyt (2026-12-27): na zdjęciach SNZH53 i tarczach złożonych z nich pod dowolną godzinę ok. 93 % kadrów z błędem
  ≤ 2 s, prawie wszystkie odczyty „pewne” są poprawne (`npm run eval`). Nie jest potwierdzone kryterium ≤ 0,3 s —
  wzorce są odczytane ze zdjęć z dokładnością ok. 1 s, a odczyt zaokrągla do pełnej sekundy.
- iPhone 16 Pro (2026-12-27): odczyt z aparatu na żywo potwierdzony. Trzy pomiary w ciągu 75 s dały +11,8 / +11,8 / +12,7 s,
  także z sekundnikiem na godzinowej i na minutowej (ten ostatni oznaczony jako niepewny). Rozrzut mieści się
  w zaokrągleniu odczytu do pełnej sekundy.
- Znane słabe miejsca: telefon pochylony o ok. 30°, sekundnik dokładnie na minutowej, wskazówki ułożone jedna na drugiej.
- iPhone (2026-12-27): pole `<input type="time">` pokazuje tylko godzinę i minutę, dlatego pełny czas zegarka i telefonu
  jest wypisany pod odchyłką.
- Trwałość danych i instalację PWA trzeba jeszcze sprawdzić na iPhonie; nie uznajemy ich za potwierdzone przed testem
  na urządzeniu.

## Otwarte pytania

- Które konkretne modele Seiko trafią do zbioru testowego (automaty, kwarce, sekundnik centralny lub mały)? To zdecyduje o fixtures i zakresie strojenia odczytu.
