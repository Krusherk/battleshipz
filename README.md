# Battleship, but the ships are secret

This is Battleship on the Zama Protocol. Both fleets live onchain encrypted, so neither player can see the other's ships while the game is running. You only learn hit or miss, three shots at a time. When the game ends, both boards are revealed.

Play it: https://battleshipz.vercel.app

## How a game goes

1. Auto Deploy puts both fleets on the board in a single transaction and stakes 0.001 ETH. The contract picks the spots at random. You don't place them by hand. Your own ships stay hidden until you tap Show my ships — that takes one signature, only when you ask for it.
2. You shoot first. Pick 3 squares and press Fire Salvo.
3. The contract checks your shots against the encrypted board and tells you hit or miss for each one. Nothing else comes back.
4. The bot shoots back at your fleet, 3 shots. You watch them land one by one, then it's your turn again.
5. First to 7 hits wins. That's the whole enemy fleet: 3 ships, 7 squares. Win and you get 0.002 ETH back — your stake plus 0.001 from the house pool. Lose and your stake goes to the pool.
6. Reveal Boards shows where every ship was.

No wallet? Play Demo on the start screen plays the same game locally, no chain, no wallet — with 100 virtual ZAMA, 10 staked per battle, win pays 20 back.

## The stake is the point

With money on the line, public fleets would let either side snipe every ship and always win. The game only works because the fleets are encrypted — the confidentiality is what makes the stake fair, not decoration. That is the whole idea.

## What stays secret

- Ship positions. Encrypted onchain. Nobody sees them during the game — not you, not the bot, not anyone watching.
- Your own fleet is the exception: only you can decrypt it, under your own wallet key.
- Each turn, the only thing that leaves the board is 3 bits: hit or miss, one per shot.
- The one thing that isn't secret: each ship lives in its own two-row band of the board. That keeps the fleets from overlapping. The exact squares are still encrypted.

## The contract

Sepolia testnet, v4 (deployed 3 Dec 2026), verified on Etherscan:

`0x544926D5BA4106Ed34BD580f5E49AeE8DbFc5840`

https://sepolia.etherscan.io/address/0x544926D5BA4106Ed34BD580f5E49AeE8DbFc5840

Superseded v3 (verified): `0x64186b68eeE6A8b5DD32664dCbEF1f84e437AdE4`.

## Run it yourself

Frontend:

```bash
cd frontend
npm install
npm run dev
```

Contract tests:

```bash
npx hardhat test
```

## What's in here

- `contracts/` — the game contract
- `frontend/` — the game you play (React + Vite)
- `test/` — contract tests
- `docs/` — design notes, gas numbers, build report

## Why this exists

Built for the Zama Developer Program, Season 5 — Confidential Gaming. The brief: build a game on Zama that only works because the state stays encrypted. Battleship fits: the whole game is a secret board. The stake makes it concrete — with money on the line, the game breaks if the fleets are public, so the encryption is load-bearing.
