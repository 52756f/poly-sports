# Tennis: Backtest auf Polymarket-Historie (2026-12-05)

Anlass: Die Papier-Ergebnisse im Tennis liefen ins Minus, vor allem Strategie B (Rangliste). Strategie A: 28 von 38 gewonnen, +0,95 $. Strategie B: 3 von 9 gewonnen, −4,95 $. B hatte jedes Mal den Außenseiter gekauft.
Frage: Wo verschätzt sich der Polymarket-Preis, und hilft die Rangliste oder eine Buchmacher-Quote?

## Daten
- **`ps_tennis_history`** (Migration 010), gesammelt mit `tools/tennis-history.mjs [since]`.
  - Inhalt: abgeschlossene Polymarket-Einzel (Moneyline, atp/wta/itf, ohne Doppel) mit Gewinner und **letztem Preis vor Spielbeginn**.
  - Quelle für den Preis: CLOB `/prices-history` mit festem Fenster `startTs/endTs`. Mit `interval=max` liefert der Endpunkt für geschlossene Märkte nichts.
  - Spielbeginn: Bei ITF steht oft nur ein Datum (00:00). Dann gilt „4 h vor Marktschluss“, gespeichert als `start_exact = false`.
- **Fallstricke beim Sammeln:**
  - Gamma-Listen brechen bei großem Offset ab, deshalb wird Tag für Tag gelistet. Zählungen über Offset waren zu niedrig.
  - Das Enddatum eines Events liegt etwa 1 Woche nach dem Spiel, deshalb sucht der Sammler bis 10 Tage in die Zukunft.
  - Ein Preis von **genau 0,50** heißt: Der Markt wurde nie gehandelt. Diese Spiele (563 ITF) werden ausgeschlossen.
- **Umfang:** 11.153 Spiele mit Preis (Sept. bis 5. Dez., Schwerpunkt November). 7.380 davon mit Platzierung beider Spieler aus den hochgeladenen ATP/WTA-Listen.
- **`ps_tennis_bookodds`** (Migration 012): Bet365-Quoten vor Spielbeginn von SofaSport für 126 ITF-Spiele vom 4.12. Gesammelt mit `tools/sofa-itf-test.mjs <datum> [max]`.
- **Auswertung:** `tools/tennis-backtest.mjs [aufschlag=0.01] [seit=YYYY-MM-DD]`, nur lesend.
  - Kauf = Preis vor Spielbeginn + 1 Cent, 5 Shares. Gebühren nicht eingerechnet.
  - z = (Siege − Σ Preis) / √Σ p(1−p). Werte unter −2 gelten als Todeszone ☠, über +2 als ★.

## Ergebnisse

### 1. Todeszonen nach Preis
Ranglistenunabhängig, also belastbar. 11.000 Spiele.

**ITF:** Außenseiter sind zu teuer, sie gewinnen seltener als bezahlt.

| Preis | gewinnt | bezahlt | z |
|---|---|---|---|
| 0,00–0,10 | 2–6 % | 5–9 % | −2,5 / −2,9 |
| 0,20–0,30 | 19–23 % | 24–28 % | −2,8 / −3,6 |
| 0,45–0,50 | 42,5 % | 48,8 % | −4,7 |

Spiegelbild: ITF-Favoriten zu 0,50–0,55 gewinnen 57 % (z +3,0), zu 0,70–0,80 drei bis vier Punkte mehr als ihr Preis. Strategie A (Favorit 0,60–0,85): ITF +1,3 % ROI.

**ATP/WTA:** keine einzelne Todeszone. Favoriten zu 0,50–0,80 sind durchweg leicht zu teuer (−2 bis −6 %), ab 0,80 leicht im Plus. Strategie A: −2,3 % ROI.

**Turnierstufen** (kleine Stichproben): M25-Favorit 0,7–0,8 ★ (+9,8 %), W35-Favorit ≥ 0,8 ☠.

**Verhältnis der Quoten** (Favorit/Außenseiter = Kurs Außenseiter / Kurs Favorit, entspricht dem Favoritenpreis): ITF 2,0–3,0 (Preis 0,67–0,75) Favorit 76,8 % gegen 71,1 % bezahlt (806 Spiele, ohne Aufschlag). ATP/WTA ohne Vorteil.

**Echte Tennis-Trades** (Tabelle `trades`, 589): Kaufpreis 0,45–0,60 ergab +136 $, Kaufpreis 0,65–0,80 ergab −75 $ (230 Trades).

### 2. Rangliste: Vorteil war eine Rückblick-Verzerrung
- **November:** Sehr stark. Exponent 1 statt 0,35: +13 % ROI. Favorit ≥ 3× besser platziert: +11 %. Favorit schlechter platziert: −17 %.
- **Verzerrung:** Die Listen sind vom 30.11.; ihre Punkte enthalten die November-Ergebnisse.
- **Ehrliche Prüfung nur mit Spielen ab 1.12.** (1.004 Spiele): Der besser Platzierte gewinnt nicht öfter als der Markt sagt (−3 bis −1 Punkte; nur bei Abstand ≥ 3× +4,7, aber nur 61 Spiele).

| Strategie (Spiele ab 1.12.) | ITF | ATP/WTA |
|---|---|---|
| A | −2,6 % (397) | −0,3 % (109) |
| B (Exponent 0,35) | +2,7 % (213) | −16,6 % (85) |
| B mit Exponent 1 | +9,6 % (203) | −8,9 % (78) |

Bei rund 200 Käufen liegt der Zufall bei etwa ±9 % ROI.

- **These des Users** (ab Platz 150 kann jeder jeden schlagen): Bei kleinem Abstand (< 1,5×) sagt die Rangliste dort nichts. Das bestätigen beide Zeiträume.

### 3. Bet365 (SofaSport) gegen Polymarket bei ITF (126 Spiele, 4.12.)
- **Log-Loss:** Polymarket 0,517, Bet365 0,537, Mittel 0,526. **Brier:** 0,176 / 0,184 / 0,180. Kleiner ist jeweils besser: **Polymarket sagt ITF besser voraus als Bet365.**
- Spieler, die Bet365 3–6 Cent höher sah, gewannen seltener (24 % gegen 30 % bezahlt).
- **Folge:** Bet365 taugt nicht als Vergleichswert für B, ein Kauf von SofaSport lohnt sich dafür nicht.
- **Verbrauch:** 155 der 200 Gratis-Abrufe im Dezember. Feste Sperre bei 10 übrigen Abrufen, `lib/sofasport.mjs`.

## Umgesetzt (Papiermodus, User 2026-12-05)
Definiert in `lib/tennis-strategies.mjs`. Ein Signal kann mehrere Strategien tragen.

| | Kauft |
|---|---|
| A | Favorit 0,60–0,85 (unverändert, Vergleichswert) |
| B | Rangliste ^0,35, aber bei ITF nicht in den Außenseiter-Todeszonen 0,20–0,30 und 0,45–0,50 |
| C | ITF-Favorit 0,70–0,80 |
| D | ITF-Favorit 0,50–0,55 oder 0,70–0,80; ATP/WTA-Favorit 0,80–0,95 |
| E | Favorit 0,60–0,85, mindestens 3× besser platziert |
| F | nur ITF: Rangliste mit Exponent 1 (prüft, ob der Dezember-Hinweis echt ist) |
| Z | Gegenprobe: ATP/WTA-Favorit 0,50–0,80; muss verlieren, wenn die Analyse stimmt |

**Vorrang:** B und F auf dem Außenseiter gegen A auf dem Favoriten: Es kaufen die Favoriten-Strategien (vorher wurde gar nicht gekauft). B/F auf dem Außenseiter ohne A: B/F kaufen, die Favoriten-Strategien setzen aus.

## Offen
- Nach 1–2 Wochen Papiermodus: Strategien vergleichen (Dashboard Tennis: „Auswertung im Papiermodus“, Linie pro Strategie). Z ist der Kontrollwert.
- Gebühren sind im Backtest nicht eingerechnet. Echte Taker-Gebühr bei einem Test-Kauf: ≈ 3 % des Einsatzes.
- Rangliste: Jede Woche neu hochladen. Ehrliche Tests immer nur mit Spielen nach dem Datum der Liste (`tennis-backtest.mjs 0.01 <tag nach Listendatum>`).
- Belag ist in den Polymarket-Daten nicht enthalten (SofaSport hätte `groundType`).

## Nachtrag: Ebenen ATP/WTA-Tour, WTA 125, Challenger, ITF (2026-12-05 abends)
`tools/tennis-tiers.mjs`: Preis vor Spielbeginn, 1 ct Aufschlag. Challenger und WTA 125 tragen auf Polymarket `atp-` / `wta-` Slugs → erkannt am Turniernamen (Tour = US Open, Masters, Basel, Wien, Hongkong …; Städtenamen = Challenger / WTA 125).
- **ATP/WTA-Tour** (~1.500 Spiele, ~5 % des Angebots): nichts Verlässliches; WTA-Favorit 0,50–0,60 −17 % (z −2,0).
- **WTA 125** (~600): zu wenig Daten.
- **Challenger** (~2.000): Favorit 0,50–0,80 −3,6 bis −5,1 % (z bis −1,9); Außenseiter 0,20–0,40 +4 bis +5 % (z ≈ 1, schwach).
- **ITF** (~11.000): Favorit 0,50–0,60 +5,4 % (z 2,9 ★), 0,70–0,80 +2,7 % (z 2,1 ★); Außenseiter fast überall ☠.
- **Vorschlag** (ATP/WTA-Tour raus, ITF-Fokus, D auf 0,50–0,60, neue G = Challenger-Außenseiter 0,20–0,40, Z auf Challenger-Favoriten) — **User: „vorläufig lassen wir alles laufen“**. Nach 1–2 Wochen Papierdaten neu prüfen. Gleiches gilt für Fußball (Männer raus → nur Frauen, offen).
- **Kurz danach, User: „ATP/WTA gleich raus“** → tennis-scan überspringt die ATP/WTA-Tour (`isMainTour` in `lib/tennis-strategies.mjs`); Challenger, WTA 125 und ITF laufen weiter, alle Strategien sonst unverändert. Z prüft damit Challenger-/WTA-125-Favoriten 0,50–0,80.

## Nachtrag 2026-12-06: eigene Elo-Wertung bringt nichts, manuelle Ränge
- `tools/tennis-elo.mjs [K] [minSpiele]`: Elo aus allen ~15.000 Polymarket-Einzeln seit 25.8., Spiel für Spiel nur mit früheren Ergebnissen (kein Blick in die Zukunft). Geprüft an 3.409 ITF-Spielen ab 15.10., bei denen beide Spieler ≥ 3 frühere Spiele hatten.
  - **Vorhersage:** Elo liegt deutlich schlechter als der Polymarket-Preis (log-loss 0,67 gegen 0,52). Eine Mischung aus Preis und Elo gibt Elo das Gewicht 0,07, bringt also praktisch nichts.
  - **Kaufregeln** (Elo-Vorteil ≥ 0,05 bis 0,15): bis Mitte November −4 bis −13 %, danach +2 bis +14 % (z ≤ 1,5). Das kippt hin und her, ist also Zufall.
  - **Vermutlicher Grund:** Polymarket listet nur einen Teil der ITF-Spiele, Elo sieht zu wenige Ergebnisse je Spieler. Der Markt weiß mehr (Form, Belag, Verletzungen, Live-Info).
- **Recherche (gemini-research):** keine ITF-Rangliste als Download oder API. WTN und UTR gibt es nur für Partner, Scraping ist laut AGB verboten. Die WTT-Rangliste endet angeblich 2026 (unbestätigt).
- **User:** Ränge werden von Hand auf der Dashboard-Seite „Ranglisten“ eingetragen, je Eintrag 60 Tage gültig. Danach zeigt sich in den Papierdaten, ob B, E und F damit besser werden.


## Nachtrag 06.12.2026: Problemzonen der Papier-Käufe → B raus, G rein, Kauf erst ≤ 8 h vor Start

117 abgerechnete Papier-Käufe, zusammen −11,80 $ (5 Anteile je Kauf), keine Gruppe mit |z| ≥ 2. Abgleich mit ~11 000 geschlossenen Spielen ab November (Favorit-Treffer gegen Preis + 1 ct):

| Zone | Papier | Verlauf | Einschätzung |
|---|---|---|---|
| Außenseiter (fast nur B) | 20 Käufe, 35 % bei Ø 45 ¢, −7,20 $ (B gesamt −10 $) | Außenseiter überteuert | echt → **B beendet**, keine Außenseiter mehr |
| Favorit 0,60–0,70 | 0,65–0,70: 52,9 % bei 68 ¢, −12,55 $ | auf keiner Stufe ein Vorteil, W50 z −3,0 | echt |
| Favorit ≥ 0,85 | 9 Käufe, −11 $ | Challenger/M15 ±0, W35 z −2,0 | nur Risiko |
| Challenger / WTA 125 | −7,40 $ (34) / −6,50 $ (11) | kein Vorteil | eher echt |
| M15 | 28 Käufe, −12,45 $ | eine der besten Stufen (0,50–0,60 z +2,1) | Pech |
| Kauf > 8 h vor Start | 37 Käufe, −19,30 $ (2–8 h: +10,40 $ bei 64) | nicht prüfbar (Verlauf kennt nur den Preis vor Start) | beobachten |

Umgesetzt (User: „B rauswerfen und mit G ersetzen, Außenseiter ist Lotterie“; „Alle erst ≤ 8 h vorher“):
- **G:** ITF M15/M25/W15, Favorit 0,50–0,60 oder 0,70–0,80 (Verlauf: M25 z +2,5 / +2,2, M15 +2,1 / +1,0, W15 +1,4 / +0,5).
- **Keine Außenseiter-Käufe** mehr, auch F nur noch auf den Favoriten.
- **Alle Strategien entscheiden erst ab 8 h vor Spielbeginn.** Bereits eingefrorene Käufe bleiben unverändert.
- Vorbehalt: kleine Vorteile, viele gleichzeitig geprüfte Bereiche → nur Papier, nach 2–3 Wochen neu bewerten.
