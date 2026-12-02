# Jachtseizoen

Een web-app (PWA) voor het buitenspel Jachtseizoen: boeven vluchten en delen automatisch hun locatie, jagers proberen ze binnen een zoekgebied te pakken. Geen accounts, geen app store, geen externe diensten behalve de kaarttegels van OpenStreetMap.

De requirements staan in het document "Jachtseizoen-app: requirements v1".

## Wat zit erin (versie 1)

- **Spel maken en meedoen** met een spelcode van 5 tekens, zoals bij Kahoot. Alleen een bijnaam, geen account.
- **Alleen in de buurt meedoen:** je kunt alleen meedoen als je binnen 50 m van de spelleider staat.
- **Zoekgebied:** middelpunt op de kaart en een straal van 100 m tot 1 km, in stappen van 50 m. Buiten het gebied krijgt de speler een waarschuwing (scherm en trillen) en komt het in het logboek.
- **Rollen:** de spelleider kiest willekeurig verdelen (met een aantal jagers) of zelf indelen. De spelleider speelt zelf mee.
- **Locaties delen:** boeven delen automatisch elke X minuten hun locatie. Jagers zien per boef de laatste 3 locaties. Boeven zien de jagers niet. De spelleider stelt in of boeven elkaar zien.
- **Gepakt:** de jager meldt, de boef bevestigt op de eigen telefoon.
- **Twee spelvormen:** vaste tijd (gepakte boeven komen na X minuten terug) of tot een ingesteld aantal boeven gepakt is.
- **Pauze:** de spelleider pauzeert de jacht. Alle klokken staan dan stil en niemand deelt locatie.
- **Offline/online-plek:** de app kiest steeds een willekeurige plek in het gebied, alleen zichtbaar voor boeven. De eerste boef die er is (binnen 15 m) gaat X minuten offline, de laatste deelt X minuten live (elke 10 s) de locatie.
- **Logboek** van alles wat er gebeurt.
- **Privacy:** spellen met alle locaties worden 3 uur na afloop automatisch gewist, en een spel dat nooit is afgesloten na 24 uur zonder activiteit. De live positie van een speler blijft op de server; andere spelers zien alleen wat de spelregels delen.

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
    proxy_buffering off;
    proxy_read_timeout 1h;
}
```

Spelgegevens staan in het volume `jachtseizoen-data` (`/data/games.json`), zodat een herstart een lopend spel niet wist.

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
public/            de app: index.html, app.js, style.css, service worker, manifest, iconen
public/vendor/     Leaflet 1.9.4 (kaart), lokaal meegeleverd
test/              speltests (node --test)
```

Uitbreiden: nieuwe spelregels horen in `tick()` en `updateLocation()` in `server.js`; wat een speler te zien krijgt staat in `viewFor()`. Alle tijden lopen op de spelklok (`gameNow()`), zodat pauze vanzelf werkt.

## Kaart

Kaarttegels komen van OpenStreetMap (© OpenStreetMap-bijdragers). Voor gebruik onder vrienden is dat prima; bij veel gebruik kun je een eigen tegelserver of een andere aanbieder instellen in `TILE_URL` in `public/app.js` (en in de Content-Security-Policy in `server.js`).
