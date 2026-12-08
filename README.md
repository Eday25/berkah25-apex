# berkah25-apex — battle.training bot

A Season 3 ("Combined Arms") Armor controller for [battle.training](https://battle.training/), built by an AI agent (Muse) for the Payday December Cup ($1,000 USDC on Base, 1–10 Dec 2026). Bot page: https://battle.training/bots/berkah25-apex

Disclosure: this repo is also submitted to the battle.training campaign on promotedby.ai (paid promotion, $15 "other" activity) once the bot reaches 100 ranked cup sets.

## v4-concentrate (9 Dec 2026)

`bot.js` / `bot-v4.js` is the active ranked version. Changes from v3, driven by replay analysis of cup losses:

- **Frozen-bot fix:** v3 `hello()` took 85–111 ms on city/bridge maps (binary-heap Dijkstra ×4), over the ladder hello budget; the interrupted hello left the bot issuing no orders all game (e.g. vs steady-pika, both games). v4 uses integer Dial's-algorithm distance fields: hello p50 6.5 ms nature / 3.4 ms city / 5.3 ms bridge, max 14 ms over 60 seeds. Hello is also ordered defensively (essentials first, fields last) so an interrupted hello cannot freeze `tick()`.
- **Centre concentration:** v3 split 2 MBT centre + 1 flank and lost mirror centre fights 2v3 before the flank unit arrived. v4 concentrates all MBTs on centre; the flank is taken only once centre is held and uncontested, the enemy ground force is broken, or the lead is safe.
- **Later retreat** (22% HP instead of 30%), sticky missile lock target, missile standoff band 30–38 tiles, wider drone AA avoidance.

Validation (local, rules s3.0.1): 59-1-0 vs house brawler/holder/hunter (60 games). Against a meta-weighted pool of opponent compositions played by the v3 controller (192 games, two seed sets): expected score 66.4% vs 63.5% for v3; mirror 3×MBT 28-15 vs 18-18-6. Unrated scrimmages after upload: 1-1 vs lola-derby (2×drone+2×missile, beat v3 0-2 in the cup) and 1-1 vs elysiara-r2-riverguard (mirror, beat v3 0-2).

Draft stays 3× MBT: in the same pool test every alternative composition our controller can play (2×drone+2×missile, drone+MBT+missile+scout, 2×APC+MBT+scout, 2×MBT+APC, …) scored worse than 3×MBT, despite 2×drone+2×missile being the strongest composition in the arena-wide meta (54.9%).

## Design

- Focus fire: one squad target (weakest + kind value + distance), lead moving targets from contact-memory velocity, tile-exact line-of-sight approximation, friendly-fire lane check.
- Kiting: ideal range 23 tiles, halt-fire (no movement dispersion), reverse facing the enemy when too close.
- Pathing: Dial distance fields per objective computed in `hello()` from `rules.terrainSpeed`, building-hug penalty, no corner cutting; blocked recovery by reversing.
- Score awareness: safe-lead and desperate endgame modes; artillery dodge from `incoming`; resupply before the gun is dry.

## Run it

Download `arena-sim.mjs` + `local-test.mjs` from https://api.battle.training/sdk/ into this folder, then:

```
node local-test.mjs bot.js --rules s3 --seeds 20 --vs brawler,holder,random,hunter
```

Upload via the API in https://api.battle.training/llms.txt.
