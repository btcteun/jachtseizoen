# Jachtseizoen

Een web-app (PWA) voor het buitenspel Jachtseizoen: boeven vluchten en delen automatisch hun locatie, jagers proberen ze binnen een zoekgebied te pakken. Geen accounts, geen app store, geen externe diensten behalve de kaarttegels van OpenStreetMap, de Overpass API (openbare paden voor de geheime plek) en (voor de statistieken) de PDOK Locatieserver.

De requirements staan in het document "Jachtseizoen-app: requirements v1".

## Wat zit erin (versie 1)

- **Spel maken en meedoen** met een spelcode van 6 tekens, zoals bij Kahoot. Alleen een bijnaam, geen account.
- **Alleen in de buurt meedoen:** je kunt alleen meedoen als je binnen 50 m van de spelleider staat.
- **Zoekgebied:** middelpunt op de kaart en een straal van 50 m tot 1 km, in stappen van 25 m. Buiten het gebied krijgt de speler een waarschuwing (scherm en trillen) en komt het in het logboek.
- **Rollen:** de spelleider kiest willekeurig verdelen (evenveel jagers als boeven, bij oneven één jager meer) of zelf indelen. De spelleider speelt zelf mee.
- **Locaties delen:** boeven delen automatisch elke X minuten hun locatie. Jagers zien per boef de laatste 3 locaties. Boeven zien de jagers niet. De spelleider stelt in of boeven elkaar zien.
- **Gepakt:** de jager meldt, de boef bevestigt op de eigen telefoon.
- **Twee spelvormen:** vaste tijd (gepakte boeven komen na X minuten terug) of tot een ingesteld aantal boeven gepakt is.
- **Pauze:** de spelleider pauzeert de jacht. Alle klokken staan dan stil en niemand deelt locatie.
- **Offline/online-plek:** de app kiest steeds een willekeurige plek in het gebied, alleen zichtbaar voor boeven. De eerste boef die er is (binnen 15 m) gaat X minuten offline, de laatste deelt Y minuten live (elke 10 s) de locatie. X en Y stel je apart in.
- **Logboek** van alles wat er gebeurt.
- **Statistieken** op `/app/stats` (knop "Statistieken" op het startscherm): aantal spellen, afgerond, gemiddeld aantal spelers en speelduur, spellen per maand en een top van gemeenten. Zie hieronder.
- **Privacy:** spellen met alle locaties worden 3 uur na afloop automatisch gewist, en een spel dat nooit is afgesloten na 24 uur zonder activiteit. De live positie van een speler blijft op de server; andere spelers zien alleen wat de spelregels delen.

## Website en app

- **Website op `/`**: Nederlandstalige informatie voor spelers en ouders, gevonden worden in zoekmachines. Pagina's: `/` (home), `/spelregels`, `/zo-werkt-de-app`, `/voor-ouders`, `/veelgestelde-vragen`, plus `/sitemap.xml` en `/robots.txt` (de server maakt die zelf; zet `SITE_URL=https://jouwdomein.nl` voor de juiste adressen). Elke pagina heeft bovenin een knop "Open de app".
- **App op `/app/`**: de PWA met eigen manifest (`start_url` en `scope` `/app/`) en service worker (`/app/sw.js`). De API blijft op `/api/`.
- **Oude links blijven werken**: `/?code=XXXXXX` gaat naar `/app/?code=XXXXXX`, `/stats` naar `/app/stats`. De oude service worker op `/sw.js` ruimt zichzelf op, zodat de website niet uit een oude cache komt. Wie de app al op het beginscherm had, komt op de website uit en tikt op "Open de app"; daarna de app opnieuw op het beginscherm zetten.

## Screenshots

Alle schermen (390 × 844) staan in [`docs/screenshots/`](docs/screenshots/).

| Start | Lobby | Spel (jager) | Spel (boef, buiten gebied) |
| --- | --- | --- | --- |
| <img src="docs/screenshots/01-start.png" width="200" alt="Startscherm"> | <img src="docs/screenshots/04-lobby.png" width="200" alt="Lobby"> | <img src="docs/screenshots/05-spel-jager.png" width="200" alt="Spel als jager"> | <img src="docs/screenshots/07-boef-buiten-zoekgebied.png" width="200" alt="Boef buiten het zoekgebied"> |

| Gepakt? | Einde | Statistieken |
| --- | --- | --- |
| <img src="docs/screenshots/08-popup-gepakt.png" width="200" alt="Pop-up gepakt"> | <img src="docs/screenshots/11-einde.png" width="200" alt="Eindscherm"> | <img src="docs/screenshots/12-statistieken.png" width="200" alt="Statistieken"> |

Het lettertype is [Montserrat](https://github.com/JulietaUla/Montserrat) (SIL Open Font License, zie `public/fonts/OFL.txt`) en wordt lokaal meegeleverd.

## Statistieken en privacy

De server houdt alleen tellers bij, in `stats.json` naast `games.json` (in Docker: `/data/stats.json`). Dit bestand wordt niet met de spellen gewist. Er staan geen namen, tokens of coördinaten in.

- Tellers: spellen aangemaakt, gestart en afgerond, totaal aantal spelers in gestarte spellen, totale speeltijd in minuten, verdeling per spelvorm en het aantal gestarte spellen per maand.
- **Gemeente:** bij de start van een spel zoekt de server één keer de gemeente op van het middelpunt van het zoekgebied, via de gratis [PDOK Locatieserver](https://www.pdok.nl/) van de Nederlandse overheid (geen account nodig). Het middelpunt gaat daarbij afgerond op 2 decimalen (ongeveer 1 km) mee. Alleen de gemeentenaam en een teller worden bewaard. Mislukt de opzoeking of ligt het gebied in het buitenland, dan telt het spel onder "Onbekend / buitenland". De start van het spel wacht niet op deze opzoeking.
- Met `STATS_REGION=off` doet de server geen PDOK-aanroep en komt alles onder "Onbekend".
- De tellers zijn op te vragen via `GET /api/stats` (JSON).

## Geheime plek op openbare paden

De geheime plek (offline/online) komt altijd op een openbare straat of een openbaar pad te liggen, niet in een tuin of huis. Bij de start van een spel haalt de server daarvoor één keer de wegen en paden in het zoekgebied op uit OpenStreetMap, via de gratis [Overpass API](https://overpass-api.de/) (geen account nodig). Daarbij gaat alleen het rechthoekige kader om het zoekgebied mee, geen spelers of namen. De paden blijven alleen in het geheugen en verdwijnen als het spel afgelopen is.

- Meegenomen: voetpaden, fietspaden, woonstraten, woonerven, voetgangersgebieden, onverharde paden en rustige wegen. Niet: drukke doorgaande wegen, opritten en paden met `access=private`.
- Duurt het ophalen lang of mislukt het (ook na één nieuwe poging), dan valt de plek terug op een willekeurig punt in het gebied. De start van het spel wacht er niet op.
- Met `PUBLIC_PATHS=off` doet de server geen Overpass-aanroep. Met `OVERPASS_URL` kies je een andere Overpass-server.

## Belangrijk om te weten

- **Scherm aan:** een web-app kan geen locatie delen als het scherm uit staat of als je een andere app opent. De app houdt daarom tijdens het spel het scherm aan (kost batterij). Neem een powerbank mee.
- **HTTPS is verplicht:** telefoons geven de locatie alleen door aan websites met HTTPS.
- **Op het beginscherm zetten:** iPhone: Safari, deelknop, "Zet op beginscherm". Android: Chrome, menu, "App installeren".

## Draaien met Docker

```bash
docker compose up -d --build
```

De app luistert dan op `127.0.0.1:3000`. Zet daar je reverse proxy met HTTPS voor. Voorbeeld voor Caddy:

```
jachtseizoen.example.nl {
    reverse_proxy 127.0.0.1:3000
}
```

Voor nginx: zet buffering uit voor live updates (Server-Sent Events):

```nginx
location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header Connection "";
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_buffering off;
    proxy_read_timeout 1h;
}
```

Spelgegevens en statistieken staan op de host in `./data` (`games.json` en `stats.json`), via een bind mount op `/data`. Een herstart of herbouw wist ze dus niet. De container draait als gebruiker `node` (uid 1000), dus maak de map eenmalig schrijfbaar:

```bash
mkdir -p data && sudo chown 1000:1000 data
```

### Instellingen (omgevingsvariabelen)

| Variabele | Standaard | Betekenis |
| --- | --- | --- |
| `PORT` | 3000 | Poort in de container |
| `JOIN_RADIUS_M` | 50 | Meedoen alleen binnen zoveel meter van de spelleider |
| `ARRIVE_RADIUS_M` | 15 | Afstand waarop een boef bij de offline/online-plek "aangekomen" is |
| `ONLINE_PING_SECONDS` | 10 | Hoe vaak een "online" boef de locatie deelt |
| `DELETE_AFTER_FINISH_HOURS` | 3 | Na zoveel uur na afloop wordt een spel gewist |
| `DELETE_IDLE_HOURS` | 24 | Spel zonder activiteit wordt na zoveel uur gewist |
| `JOIN_CHECK` | aan | Zet op `off` om de 50 m-controle uit te zetten (alleen voor testen) |
| `STATS_REGION` | aan | Zet op `off` om geen gemeente op te zoeken via PDOK |
| `PUBLIC_PATHS` | aan | Zet op `off` om de geheime plek niet op openbare paden te leggen (geen Overpass-aanroep) |
| `OVERPASS_URL` | `https://overpass-api.de/api/interpreter` | Overpass-server voor de openbare paden |
| `TRUST_PROXY` | uit | Zet op `1` achter een reverse proxy, zodat de limieten per echt IP-adres tellen (staat aan in `docker-compose.yml`). Niet aanzetten als de app direct aan internet hangt. |
| `MAX_GAMES` | 5000 | Maximaal aantal spellen tegelijk |
| `STATS_FILE` | `stats.json` naast `games.json` | Bestand voor de statistieken |

## Lokaal ontwikkelen

Nodig: Node.js 20 of nieuwer. Er zijn geen npm-pakketten nodig.

```bash
npm start        # http://localhost:3000 (locatie werkt op localhost ook zonder HTTPS)
npm test         # speltests met gesimuleerde spelers
```

Thuis testen met één telefoon en een laptop: start met `JOIN_CHECK=off npm start`.

## Opbouw

```
server.js          API, spelregels en spelklok (Node.js, geen afhankelijkheden)
lib/geo.js         afstand en willekeurig punt in een cirkel
lib/stats.js       statistieken (alleen tellers) en de gemeente-opzoeking via PDOK
lib/paths.js       openbare wegen en paden (OpenStreetMap/Overpass) voor de geheime plek
public/            website: index.html, spelregels.html enz., site.css, img/; gedeeld: fonts/, iconen
public/app/        de app: index.html, app.js, style.css, sounds.js, service worker, manifest
public/vendor/     Leaflet 1.9.4 (kaart), lokaal meegeleverd
test/              speltests (node --test)
```

Uitbreiden: nieuwe spelregels horen in `tick()` en `updateLocation()` in `server.js`; wat een speler te zien krijgt staat in `viewFor()`. Alle tijden lopen op de spelklok (`gameNow()`), zodat pauze vanzelf werkt.

## Kaart

Kaarttegels komen van OpenStreetMap (© OpenStreetMap-bijdragers). Voor gebruik onder vrienden is dat prima; bij veel gebruik kun je een eigen tegelserver of een andere aanbieder instellen in `TILE_URL` in `public/app/app.js` (en in de Content-Security-Policy in `server.js`).
