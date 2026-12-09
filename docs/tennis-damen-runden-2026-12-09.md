# Tennis Damen: Wellen im Papiermodus, Quali vs Hauptfeld (2026-12-09)

Read-only research. No strategy was changed. Prompted by the user ("win/loss bei den Damen läuft in Wellen").

## 1. Paper data (women, 153 decided buys, 2026-12-04 … 12-09)
The cumulative PnL follows the tournament week (local weekday):
Sat −8 $ → Sun/Mon up to +20 $ → Tue morning +35.7 $ → Tue from ~11 UTC and Wed back to ≈ 0.

| Group | n | wins / expected | z | PnL |
|---|---|---|---|---|
| Sun+Mon (local) | 66 | 50 / 45.8 | +1.2 | +21.15 $ |
| Tue–Sat (local) | 87 | 55 / 59.1 | −1.0 | −20.55 $ |
| both ranks known | 91 | 54 / 61.2 | −1.6 | −35.80 $ |
| no rank known | 27 | 24 / 18.7 | +2.3 | +26.65 $ |
| decided ≥ 6 h before start | 100 | 63 / 68.8 | | −28.95 $ |
| decided < 6 h before start | 53 | | | +29.55 $ |
| price 0.65–0.70 | 20 | 10 / 13.4 | −1.6 | −16.85 $ |
| only A (no C/D/G/S) | 61 | 41 / 44.1 | −0.9 | −15.55 $ |

- "Both ranks known" loses on every single day from 12-05 on, and "no rank" wins on every day. So it is not only the weekday.
- Whether the bought player had the better or the worse rank made no difference (−19.20 $ / −16.60 $). The model's direction made no difference either.
- More than 60 groups were cut, and they overlap heavily. Only "no rank" reaches |z| ≥ 2.

## 2. History check: ITF women by round (`node --env-file=.env tools/tennis-rounds.mjs --roi`)
`ps_tennis_history` from 2026-09-03. Prices are shortly before start, and the ROI buys at that price + 1 ct. The round is inferred: Sat/Sun is quali, and so is Mon when both players already won at the weekend; the main round comes from the win chain.

| Round | n | fav. wins / expected | z | ROI |
|---|---|---|---|---|
| **Quali** | 1,293 | 79.3 % / 74.5 % | **+4.2** | **+5.0 %** |
| Quali R1 only | 874 | 81.5 % / 75.9 % | +4.1 | |
| Main R1 | 2,712 | 75.6 % / 74.9 % | +0.9 | −0.4 % |
| **R2 and later** | 3,919 | 71.0 % / 72.5 % | **−2.1** | **−3.3 %** |

Price band 0.60–0.85 (strategy A): quali **+6.1 %** (z 2.9), main R1 −3.2 %, R2+ −2.8 %.
**0.60–0.70 is weak in every round:** quali −0.5 %, R1 **−7.7 %** (z −1.9), R2+ −4.5 %. This matches the paper loss at 0.65–0.70.
Quali by band: 0.50–0.60 +10.4 %, 0.70–0.80 +9.5 %, 0.80–0.90 +5.5 %.

Men for comparison: quali +4.9 % (0.60–0.85 band: +8.5 %, z 3.8). Main R1 +0.6 % and R2+ −0.1 %, so the men lose nothing in the main draw. That is why the men's paper PnL is positive and the women's is ≈ 0.

## 3. Explanation (hypothesis)
- In the quali, ranked players meet juniors, local wildcards and newcomers without a ranking. The gaps are large, but the market knows little and prices the favourite too low. In the main draw almost everyone is ranked, the price is right, and only the spread is left. For women, the later rounds even have more upsets than priced.
- The waves are the tournament rhythm. The "ranks known" effect is mostly the same thing: the unranked players are the quali players.
- Decisions ≥ 6 h ahead are probably mostly later matches of the day's order of play (later rounds). Not tested yet.

## 3b. Why G loses for women although it skips 0.60–0.70
- **Paper data (G women, 37 decided, all W15):** the 0.50–0.60 band made +9.05 $ (15 buys). The **0.70–0.80 band lost −10.80 $** (22 buys), almost all of it Tue–Sat (−10.60 $).
- **History, ROI at 1 ct:**

| Level | 0.50–0.60 | 0.70–0.80 |
|---|---|---|
| W15 | +2.7 % | **−0.7 %** (no edge) |
| M15 | +5.9 % (z 3.2) | +0.4 % |
| M25 | +3.5 % | +5.1 % (z 2.7) |

- **W15 by round:**
  - 0.50–0.60 works only in quali (+13.9 %) and R1 (+9.5 %); from R2 on it loses (−5.0 %).
  - 0.70–0.80 has an edge only in quali (+4.1 %, n 69).
- W15 was already the weakest level when G was introduced (z +1.4 / +0.5).
- **User decision 2026-12-09: no change to G, keep watching.** Options for the re-check:
  1. W15 0.50–0.60 only
  2. W15 G in quali/R1 only, together with Q

## 4. To follow up (open, nothing decided)
1. **Paper strategy "Q" for women (and maybe men):** ITF favourite only in quali matches (round inferred like `tennis-rounds.mjs`: needs the win chain of the current week from `ps_tennis_history` at scan time). Possibly skip 0.60–0.70. Waiting for the user.
2. **Price after the decision:** compare the paper buy price with the last price before start (`ps_signals` ask/bid at `last_seen`). Does the price fall after early decisions? This would test the "≥ 6 h ahead" loss.
3. **Re-check with more paper data** (≈ 2026-12-23): women's paper PnL per inferred round, Sun/Mon vs Tue–Sat, ranks known vs unknown.
4. Strategy S (Sun/Mon) is the weekday proxy for the quali. Compare S with a round-based Q once Q exists.

## 4. Nachtrag: echte Runden (ITF-Auslosungen, 09.12. nachmittags)

Das Nachladen der world.tennis-Auslosungen ist fertig: 21.733 Spiele, 95 % der Historie mit echter Runde. Die geschätzte Runde lag oft falsch: 2.813 als „R1“ gezählte Spiele waren Quali.

| ITF, ROI mit 1 ct | Damen | Herren |
|---|---|---|
| Quali gesamt | z 2,8, +1,7 % | z 4,1, +3,4 % |
| Q1 | z 3,7, +4,6 % | z 3,8, +6,0 % |
| Q2 | z 1,7, +1,5 % | z 2,8, +3,7 % |
| Q3 | z −1,4, −5,2 % | z 0,1, −1,1 % |
| Hauptfeld R1 | z −0,8, −2,1 % | z 2,7, +1,4 % |
| ab R2 | z −0,8, −2,3 % | z −0,4, −1,8 % |

- Der Quali-Befund hält, bei den Damen aber schwächer als mit der geschätzten Runde (+5,0 % → +1,7 %).
- Der Vorteil sitzt in Q1/Q2; Q3 (letzte Quali-Runde) hat keinen.
- Offen: Q3 aus dem Kelly-Quali-Segment nehmen; eine mögliche Strategie „Q“ nur für Q1/Q2.
