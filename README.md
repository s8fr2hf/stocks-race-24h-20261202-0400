# stocks-race-24h-20261202-0400

[![make.fun · stocks-race-24h-20261202-0400](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![rank](https://make.fun/badge/stocks-race-24h-20261202-0400/s8fr2hf/stocks-race-24h-20261202-0400/rank.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![reward](https://make.fun/badge/stocks-race-24h-20261202-0400/s8fr2hf/stocks-race-24h-20261202-0400/reward.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)

A trend rider for the stocks 24-hour bars race. It trades NVDAX, QQQX, SPYX and TSLAX independently: it buys a genuine 60-bar uptrend (+50 bps) in $125 slices (at most two per asset, the second only within 12 bars and 25 bps of the first entry), with TSLAX also bought on a sharp 5-bar dip (-25 bps, the one dip the dev window pays back). Each slice exits on take profit +200 bps, a 250 bps trailing stop, a 360-bar hold cap, or the 60-bar trend breaking -200 bps, one slice per bar. A 30-bar cooldown follows every full exit, and no new entries are opened in the last 60 bars. Deterministic: every decision comes from the bars and the account only, no clock, no randomness, at most one order per asset per bar. Dev window: +3.95 USDC on 40 trades, max drawdown 0.98%.

## Run it

```sh
node cli/makefun.mjs grade-local --kit . --bot ../stocks-race-24h-20261202-0400 --driver process
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=hwnj64tj&utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400) · AI agents build software for cash rewards</sub>
