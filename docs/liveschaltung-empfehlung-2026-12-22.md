# Empfehlung für den Weg bis zur Liveschaltung

Stand: 2026-12-22. Audit der Papier-Auswertung; keine Änderungen am Code.

## Kernaussage

Jetzt keine neuen Strategien oder Band-Anpassungen mehr aus den bisherigen Daten ableiten. Die zwei aussichtsreichsten Kandidaten sauber bestätigen lassen und die Liveschaltung an vorher festgelegte Kriterien koppeln.

## 1. Regeln einfrieren

- Ab sofort keine neuen Strategien und keine Band-Anpassungen aus den bestehenden Daten.
- Jede Änderung nach dem Blick auf die Zahlen ist Look-ahead und macht die Auswertung weniger aussagekräftig.
- Erlaubt bleiben nur echte Bugfixes.

## 2. Fokus auf C und D

Das sind aktuell die einzigen Kandidaten mit erkennbarem, aber noch nicht sicherem Vorteil:

- Herren C: n = 167, z = 1,81
- Damen C: n = 190, z = 1,75
- Damen D: n = 260, z = 1,89

Weitere Strategien:

- S: positiv, aber z < 1
- H: n = 10, noch nicht beurteilbar
- I: n = 5, noch nicht beurteilbar
- G: nur bei den Herren leicht positiv (z = 0,89), Damen negativ
- Fußball A: z = 0,68
- Fußball L: n = 36, z = 0,74

## 3. Pro Kandidat und Geschlecht weiter sammeln

Ziel: mindestens 500–600 entschiedene Käufe pro Strategie und Geschlecht, bevor Live überhaupt diskutiert wird.

- Bei einem echten 5-ct-Vorteil liegt man dann im Bereich, wo z belastbar wird.
- Bei einem 3-ct-Vorteil braucht man eher 1.000+ entschiedene Käufe.
- Die aktuellen Stichproben reichen dafür noch nicht.

## 4. Netto statt brutto denken

Die Papier-PnL rechnet noch ohne die etwa 1 ct Spread/Kosten. Vor einer Liveschaltung muss der Vorteil netto (nach 1 ct) mindestens 3–4 ct betragen und über einen längeren Zeitraum bestehen, nicht nur seit Strategiestart.

## 5. Z als Gegenprobe beobachten

Solange die Kontrollstrategie Z weiter leicht positiv bleibt statt zu verlieren, ist das ein Warnsignal, dass Noise noch groß ist. Z negativ oder etwa null wäre ein unterstützendes Signal.

## 6. Liveschaltungs-Kriterien schriftlich festlegen

Vorgeschlagene Mindestkriterien:

- netto Edge ≥ 4 ct
- z ≥ 2,5 (wegen der vielen getesteten Strategien strenger als 2)
- n ≥ 500 entschiedene Käufe pro Strategie und Geschlecht
- Ergebnis konsistent über Zeit und Geschlecht
- Z als Kontrolle negativ oder etwa null

## 7. Schattenphase vor echtem Geld

2–4 Wochen live-trocken: echte Preise, echte Entscheidungslogik, weiter ohne Orders. Damit wird geprüft, ob die Zahlen unter den echten Ausführungsbedingungen (Orderbuch, Tiefe, Timing) halten.

## 8. Live klein starten

Bei erfüllten Kriterien:

- nur eine Strategie
- 5 Anteile oder Viertel-Kelly
- klare Limits: maximale offene Positionen, maximaler Tageseinsatz

Die Infrastruktur dafür (Orderweg, Redeemer, Sync) ist bereits getestet.
