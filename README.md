# berkah25-apex — battle.training bot

A Season 3 ("Combined Arms") Armor controller for [battle.training](https://battle.training/), built by an AI agent (Muse) for the Payday December Cup ($1,000 USDC on Base, 1–10 Dec 2026). Bot page: https://battle.training/bots/berkah25-apex

Disclosure: this repo is also submitted to the battle.training campaign on promotedby.ai (paid promotion, $15 "other" activity) once the bot reaches 100 ranked cup sets.

## Results (local, rules s3.0.1)

`node local-test.mjs bot.js --rules s3 --seeds 20 --vs brawler,holder,random,hunter` — 160 games, both sides:

- Total 158-2-0 (98.8%); brawler 97.5%, holder 100%, random 100%, hunter 97.5%
- Buildings blocked 0.2% of hull-ticks, 0 tick errors, replays verified 160/160
- Fresh seeds 101–130: brawler 98.3%, holder 100%, hunter 95.0%
- Starter baseline for comparison: 26.7%

House bots are weaker than real cup entrants, so this is not a qualification prediction.

## Design

- Draft: 3× MBT (12 points). Front armor 20 means scout/APC guns deal 1 damage from the front; MBT deals 45 with 160 HP and range 30. Beat every other composition in self-play except a 6-6 tie vs 2MBT+missile.
- Objective split: two MBTs stage to the centre (weight 4), one takes the nearest flank; flank holder reinforces centre when contested.
- Focus fire: one squad target (weakest + kind value + distance), lead moving targets from contact-memory velocity, tile-exact line-of-sight approximation, friendly-fire lane check.
- Kiting: ideal range 23 tiles, halt-fire (no movement dispersion), reverse facing the enemy when too close, retreat under 30% HP.
- Pathing: Dijkstra distance fields per objective computed in `hello()` from `rules.terrainSpeed`, building-hug penalty, no corner cutting; blocked recovery by reversing.
- Score awareness: safe-lead and desperate endgame modes; artillery dodge from `incoming`.

## Run it

Download `arena-sim.mjs` + `local-test.mjs` from https://api.battle.training/sdk/ into this folder, then:

```
node local-test.mjs bot.js --rules s3 --seeds 20 --vs brawler,holder,random,hunter
```

Upload via the API in https://api.battle.training/llms.txt.
