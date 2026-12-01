# Battleship, but the ships are secret

This is Battleship on the Zama Protocol. Both fleets live onchain encrypted, so neither player can see the other's ships while the game is running. You only learn hit or miss, three shots at a time. When the game ends, both boards are revealed.

Play it: https://battleshipz.vercel.app

## How a game goes

1. Auto Deploy puts both fleets on the board. The contract picks the spots at random. You don't place them by hand.
2. You shoot first. Pick 3 squares and press Fire Salvo.
3. The contract checks your shots against the encrypted board and tells you hit or miss for each one. Nothing else comes back.
4. The bot shoots back at your fleet, 3 shots. You watch them land one by one, then it's your turn again.
5. First to 7 hits wins. That's the whole enemy fleet: 3 ships, 7 squares.
6. Reveal Boards shows where every ship was.

No wallet? Play Demo on the start screen plays the same game locally, no chain, no wallet.

## What stays secret

- Ship positions. Encrypted onchain. Nobody sees them during the game — not you, not the bot, not anyone watching.
- Your own fleet is the exception: only you can decrypt it, under your own wallet key.
- Each turn, the only thing that leaves the board is 3 bits: hit or miss, one per shot.
- The one thing that isn't secret: each ship lives in its own two-row band of the board. That keeps the fleets from overlapping. The exact squares are still encrypted.

## The contract

Sepolia testnet, verified on Etherscan:

`0x1353584242De026069643e510C577C3f88A31BfC`

https://sepolia.etherscan.io/address/0x1353584242De026069643e510C577C3f88A31BfC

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

Built for the Zama Developer Program, Season 5 — Confidential Gaming. The brief: build a game on Zama that only works because the state stays encrypted. Battleship fits: the whole game is a secret board.
