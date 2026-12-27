# Prywatne fixtures

Umieszczaj tu zdjęcia z dokładnym czasem referencyjnym telefonu i ręcznie potwierdzonym odczytem tarczy.
Pliki graficzne w tym katalogu są ignorowane przez Git, żeby przypadkowo nie publikować zdjęć użytkownika.
Przed świadomym dodaniem publicznych fixtures usuń metadane EXIF, w tym GPS, i uzyskaj zgodę właściciela zdjęcia.

Wzorce są w `truth.json` (też tylko lokalnie), po jednym obiekcie na zdjęcie: `file`, `time` (`HH:MM:SS` z tarczy), `rotation`
(obrót tarczy w stopniach) oraz `cx`, `cy`, `bezel` — środek i promień bezela w pikselach obrazu o szerokości `viewWidth`.
`node tests/mix.ts` składa z nich tarcze `mix-*.png` z dowolną godziną (nazwy zdjęć źródłowych są w tym skrypcie).
