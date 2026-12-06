# Fußball: NO-Käufe auf Polymarket-Historie (2026-12-05)

**Frage des Users:** Lohnt NO, etwa auf den Favoriten, wenn ein Remis wahrscheinlich bzw. kein klarer Favorit da ist? Oder NO auf das Remis, wenn der Preis passt?

## Daten
- **`ps_football_history`** (Migration 013), gesammelt mit `tools/football-history.mjs [since]`.
  - Inhalt: abgeschlossene Polymarket-Spiele mit drei Moneyline-Märkten (Heim/Remis/Auswärts). Pro Markt der letzte Ja-Preis vor Anpfiff, dazu das Ergebnis.
  - Umfang: 3.822 Spiele seit 1.11.2026.
- **Auswertung:** `tools/football-backtest.mjs [aufschlag=0.01] [seit]`.
  - NO-Preis = 1 − Ja-Preis + Aufschlag, 5 Shares, Gebühren nicht eingerechnet.
  - Nur saubere Bücher vor Anpfiff (Summe der drei Ja-Preise 0,95–1,10) → 3.629 Spiele.
  - Ausgeschlossen: nie gehandelte Märkte (dreimal ~0,50) und Spiele mit falscher Anstoßzeit (Preis schon aus dem Spiel, z. B. Remis 0,99).

## Ergebnis: Polymarket bepreist Fußball fast genau richtig
- **Ausgänge:** Favorit 54,0 %, Remis 23,6 %, Außenseiter 22,5 %. Kein Preisbereich weicht deutlich ab, außer dem Remis zu 0,15–0,20: tritt nur zu 13,9 % ein statt der bepreisten 17,8 % (z −2,1).

| Variante | Käufe | ROI | z |
|---|---|---|---|
| NO Favorit, wenn Remis ≥ 0,26 / 0,28 / 0,30 / 0,32 | 1.511 / 805 / 322 / 103 | 0,0 / +1,1 / +0,3 / −9,2 % | ≈ 0 |
| NO Favorit, wenn Favorit ≤ 0,40 / 0,45 / 0,50 | | 0,0 / −0,1 / −0,7 % | ≈ 0 |
| NO Außenseiter, wenn Remis ≥ 0,26–0,30 | | −2,7 bis −3,4 % | −1 bis −1,7 |
| **NO Remis, wenn Remis 0,15–0,20** | 425 | **+3,5 %** | 1,6 |
| NO Remis, andere Preisbereiche | | −2,3 bis +4,9 % | ≤ 0,5 |
| A heute (JA Favorit 0,50–0,80) | 1.698 | +0,7 % (Männer 0,0 %) | 0,4 |
| A heute, nur Frauen | 51 | **+21,9 %** (78 % Treffer) | 2,1 |

## Entscheidung
User 2026-12-05: **„lass es so“**. Keine NO-Strategien bei Fußball.
- Der einzige Hinweis (NO Remis 0,15–0,20, +3,5 %) ist nicht signifikant, und die Gebühren (≈ 3 % des Einsatzes) würden ihn fast auffressen.
- Frauenfußball mit A bleibt das stärkste Muster.

## Nachtrag 2026-12-06: Ligenauswahl hält nicht
- **Test:** Favorit 0,50–0,80, Ligen ausgewählt bis 19.11., danach geprüft bis 5.12.
- **Gute Ligen (z ≥ 1):** vorher +32,6 % → danach +5,4 % (84 Käufe, z 0,6). Mit ROI ≥ 10 % als Auswahl: danach −4,4 %.
- **Schlechte Ligen (z ≤ −1):** vorher −27,6 % → danach −11,2 % (41 Käufe). Schwacher Hinweis, dass ein Ausschluss eher trägt als eine Auswahl.
- **User:** keinen wöchentlichen Sammel-Job, weiter Papierdaten sammeln. Später mit `tools/football-history.mjs` nachladen und den Test wiederholen.
