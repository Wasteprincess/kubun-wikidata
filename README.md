# Kubun · Spiele aus Wikidata

Kubun ordnet Dinge räumlich nach Ähnlichkeit: Im Zentrum steht ein Eintrag, ähnliche liegen nah, unähnliche weit weg.
Wer ein Merkmal mit Sternen gewichtet, formt die Welt um. Dieser Prototyp testet Kubun mit einem echten, offenen
Datensatz: Videospiele aus [Wikidata](https://www.wikidata.org).

Kubun ist für visuelle und räumliche Denkerinnen gedacht, deshalb zeigt jeder Knoten ein Bild.

## Grundsatz: nur Interface

Dieses Repo enthält **keine Daten und keine Bilder**.

- **Daten:** Der Browser der Person, die Kubun benutzt, fragt sie direkt beim
  [Wikidata Query Service](https://query.wikidata.org) ab. Wikidata steht unter CC0. Ein Zwischenspeicher liegt
  höchstens eine Woche im Browser dieser Person (localStorage), nie auf einem Server von Kubun.
- **Bilder:** werden direkt von ihrer Quelle eingebunden, nicht kopiert.
  1. Steam-Shopbilder über die Steam-ID aus Wikidata (P1733). Die Rechteinhaber veröffentlichen sie dort selbst.
  2. Sonst freie Bilder von Wikimedia Commons (P18 Bild, P154 Logo); Lizenz und Urheber stehen auf der Dateiseite,
     die Kubun verlinkt.
  3. Sonst eine Kachel mit Anfangsbuchstaben.

  Nicht verwendet werden Cover aus der englischen Wikipedia: Sie liegen dort nur unter US-Fair-Use, nicht mit Erlaubnis
  der Rechteinhaber.
- Rechte an Bildern und Marken bleiben bei den jeweiligen Inhabern. Keine Rechtsberatung; vor einem öffentlichen
  Launch prüfen lassen.

## Ausprobieren

- Live: https://wasteprincess.github.io/kubun-wikidata/ (erstes Laden etwa eine Minute, danach eine Woche aus dem Browser-Zwischenspeicher)
- `?demo` lädt 32 Beispielspiele aus `tests/fixtures/demo.json` statt Wikidata (aus dem Gedächtnis, ungeprüft, nur für
  Tests und Vorführungen ohne Netz).
- `?center=Q…` setzt das Zentrum auf ein Wikidata-Objekt.
- Unter **Daten**: Anzahl der Spiele (200, 400, 800), Seltenheitsschalter, neu laden, **Abdeckung je Merkmal** in
  Wikidata und **Messung** (Erhalt der Reihenfolge nach Ähnlichkeit, Überlappungen).

Lokal: irgendeinen statischen Server im Repo starten (z. B. `python3 -m http.server`) und `index.html` öffnen.

## Bedienung

Eine Oberfläche für alle Kubuns: Sie richtet sich nach dem Schema, nicht nach einer festen Domäne. Die Funktionen
stammen aus der Vorschau v3 des Demonstrators (Konzept, Abschnitt 14) und sind hier verallgemeinert.

- **Antippen** zeigt, warum ein Eintrag dort liegt; zweimal antippen setzt ihn ins Zentrum.
- **Sterne** auf einem Merkmal (bis drei) formen die Welt um; Merkmal und Merkmalsgruppe zählen mehr.
- **Höfe** um das Zentrum umschließen die sehr ähnlichen und die ähnlichen Einträge.
- **Wegweiser** am Rand zeigen zu Abstechern: Einträge weit draußen, die mit dem Zentrum nur etwas Seltenes teilen.
  Ihre Zahl steuert der Regler „Abenteuerlust“ unter Daten.
- **Kompass:** Himmelsrichtungen aus beliebigen Merkmalswerten; die Welt zieht in diese Richtungen.
- **Mutant** („Portal 2, aber Horror statt Puzzle“) und **Ghost** (ein Spiel, das es nicht gibt): Geänderte und
  gewählte Merkmale wirken automatisch als Gewicht mit einem Stern. Beide bleiben nur im Browser.
- **Spur der Welten** oben: zurück zu jeder früheren Welt, gleiche Konfiguration ergibt dieselbe Lage.
- **Schweben:** Knoten bewegen sich ganz leicht (abschaltbar, aus bei „Bewegung reduzieren“).

## Aufbau

| Pfad | Inhalt |
|---|---|
| `index.html`, `style.css`, `app.js` | Oberfläche, richtet sich nach dem Schema |
| `core/kubun-core.js`, `core/kubun-world.js` | Kern und Welt, unverändert aus [kubun-demonstrator](https://github.com/Wasteprincess/kubun-demonstrator) |
| `src/wikidata.js` | Abfragen, Auswertung, Bildquellen, Lücken, Abdeckung; lädt im Browser |
| `schemas/spiele.yaml` | Quelle des Schemas: Facetten, Wikidata-Eigenschaften, Gruppen, Gewichte (vorläufig) |
| `schemas/spiele.json` | daraus erzeugt (`npm run build`), wird von der Seite geladen |
| `tests/` | Node-Tests (`npm test`), Beispieldaten |

### Auswahl und Merkmale

Auswahl: Videospiele (Q7889) mit Steam-ID (P1733), sortiert nach Zahl der Wikipedia-Sprachversionen (Sitelinks).

| Gruppe (Gewicht) | Merkmale (Wikidata) |
|---|---|
| Inhalt (0,35) | Genre P136, Spielmechanik P4151, Reihe P179, Thema P921, Handlungsort P840 |
| Spielweise (0,15) | Spielmodus P404, Eingabegerät P479 |
| Studio und Team (0,20) | Entwicklung P178, Publisher P123, Game Design P287, Musik P86 |
| Technik (0,10) | Engine P408, Plattform P400 |
| Zeit (0,10) | Jahr der Erstveröffentlichung P577 (τ = 5 Jahre) |
| Herkunft (0,05) | Herkunftsland P495 |
| Freigabe (0,05) | PEGI P908 |

Alle Gewichte sind vorläufige Startwerte (05.12.2026) und noch nicht kuratiert.

## Befunde

**Lückenhafte Einträge wirkten näher (05.12.2026, behoben).** Nach der alten Regel (Konzept 3.1) zählten fehlende
Angaben weder für noch gegen die Nähe. Zu Portal 2 lag dadurch Team Fortress 2 (Abdeckung 0,65, d = 0,190) vor Portal
(Abdeckung 0,79, d = 0,234). Neue Regel, von Greta freigegeben: eine Lücke zählt mit dem mittleren Abstand dieser
Facette im Datensatz, gewichtet mit κ = 0,5 (`missing: {mode: expected, weight: 0.5}` im Schema). Jetzt liegt Portal
vorn (0,304 gegen 0,334). Kern und Welt rechnen gleich; ohne den Schlüssel gilt die alte Regel (Filme im Demonstrator).

**Seltenheitsgewicht bei Listen.** „Einzelspieler“ kommt fast überall vor und zählt durch ln(N/n) kaum noch; fehlt dem
Kandidaten dafür „Mehrspieler“, wiegt das schwer (Spielmodus Portal 2 → Portal: δ = 0,96).

**Erste Messung mit echten Daten (05.12.2026, 400 Spiele aus Wikidata, Zentrum Portal 2, Lückenregel κ = 0,5):**
Trefferquote 4 nächste 0,51, 8 nächste 0,49, Spearman 0,51, keine Überlappungen; alle sichtbaren Knoten mit Steam-Bild.
Nächste zu Portal 2: Portal, Left 4 Dead 2, Team Fortress 2, Half-Life 2: Episode One. Mit „Puzzle-Computerspiel ★★★“
rücken World of Goo, Machinarium, 2048, Untitled Goose Game und Stray ans Zentrum (Trefferquote 8 bleibt 0,49).
Zum Vergleich Beispieldaten (32 Spiele): Trefferquote 4 = 0,27, 8 = 0,41, Spearman 0,27.

**Abdeckung in Wikidata (400 Spiele):** Genre, Spielmodus, Plattform, Jahr 100 %; Herkunftsland, Entwicklung, Publisher
99 %; Eingabegerät 93 %; Reihe 86 %; PEGI 81 %; Engine 71 %; Musik 64 %; Handlungsort 64 %; Game Design 18 %;
Spielmechanik 13 %; Thema 13 %. Spielmechanik und Thema sind für Game Design am interessantesten und am dünnsten: der
erste Kandidat fürs Anreichern.

**Laden:** Die Liste (alle Videospiele mit Steam-ID nach Sitelinks) braucht bei Wikidata etwa 20 Sekunden. Wikidata
begrenzt die Rechenzeit je Nutzer und Minute; abgewiesene Anfragen erscheinen im Browser als Netzfehler. Der Lader
wiederholt sie mit Pausen und lädt die Merkmale nacheinander.

## Anreichern (nächste Ausbaustufe)

Jeder Eintrag zeigt, welche Merkmale in Wikidata fehlen, mit Link zum Ergänzen. Daraus soll ein Spiel werden: Jeder
Kubun legt fest, welche Kategorien er braucht; Spielerinnen ergänzen fehlende Angaben direkt in Wikidata. Davon
profitieren Kubun, Wikipedia und alle anderen, die Wikidata nutzen. Die Zuordnung uneinheitlicher Wikidata-Werte zu den
Kategorien eines Kubuns (z. B. welche Genres zusammengehören) ist eine kuratierte Einschätzung und gehört in eine
Kubun-eigene Wissensbasis (Meta-Kubuns), nicht nach Wikidata.

## Tests

```
npm install
npm test
```

## Lizenz

Code: [Mozilla Public License 2.0](LICENSE). Schemas (`schemas/`): CC0 1.0.
Ein Projekt von Greta Hoffmann.
