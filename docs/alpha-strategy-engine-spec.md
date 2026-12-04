# Learn With Alpha — Strategy Engine Specification

This document records the user's personal method for an educational strategy workspace. The dedicated page is `/strategy.html`.

## Workflow
1. Monthly: draw major BRS and BLS trendlines with ray tools.
2. Weekly: refine important trendlines.
3. 4H: monitor price approaching, touching, rejecting or breaking trendlines.
4. Liquidity: mark zones where two or three candle wicks have approximately equal highs or lows.
5. Wait for candle-close and candlestick confirmation; in near-line situations the user may wait for 2–3 candles.
6. Place a hypothetical stop beyond the relevant trendline: above BRS for a downside study, below BLS for an upside study.
7. Minimum planning reward/risk preference is 1:2. 1:5 and 1:10 are extended scenarios, not promises.

## Distance interpretation
- About 500 points: watch zone / still far.
- About 200–300 points: acceptable gap to monitor, not confirmation by itself.
- Touch: stronger interaction.
- Points are instrument-specific; do not assume universal price units.

## Directional interpretation
- BRS close below line: downside interpretation; close above: upside interpretation.
- BLS close below line: downside interpretation; close above: upside interpretation.
- Distinguish approach, touch, rejection and breakout. A line interaction alone is not a trade signal.

## Candle examples
Bullish examples discussed: Hammer, Bullish Engulfing, Morning Star, Three White Soldiers.
Bearish examples discussed: Hanging Man, Bearish Engulfing, Evening Star, Dark Cloud Cover, Three Black Crows.
Doji is context-dependent / indecision, not inherently bullish or bearish.

## Signal discipline
Quality over quantity. WAIT is a valid result. Do not create a signal just to create activity. Incomplete, conflicting or ambiguous conditions remain WAIT / NEEDS REVIEW.

## Not yet precisely defined
- Exact meaning of BRS and BLS as the user uses these labels.
- Exact candle pattern criteria and whether 2–3 candles are required after every touch or only near-line approaches.
- Whether a breakout needs one close or additional candle confirmation.
- Instrument and point definition for the 200–300 / 500 thresholds.
- Exact stop buffer beyond trendline.
- Target selection rule (fixed multiple vs next support/resistance or liquidity).
- Priority when Monthly / Weekly and 4H structures conflict.

## Safety and validation
The page is a checklist and hypothetical calculator only. It does not execute orders or provide live trading instructions. Before any live use, the logic needs precise rules, historical backtesting with fees/spread/slippage, out-of-sample validation and paper trading. No accuracy or return is guaranteed.
