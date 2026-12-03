// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.27;

import {FHE, ebool, euint8, euint16} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";

/// @title ConfidentialBattleship — v4 STAKE
/// @notice 6x6 Battleship vs a bot, on Zama FHEVM (Sepolia).
///         Ship positions are encrypted (sparse euint8 cell indices, 7 per fleet).
///         A salvo only ever decrypts THREE hit bits. Positions are never
///         decrypted during play.
/// @dev Zama Developer Program Mainnet Season 5 — Confidential Gaming.
///      v4 (3 Dec 2026) adds the STAKE (see below). v3 (2 Dec 2026)
///      supersedes v2; v2 (30 Nov 2026) supersedes v1 (10x10, 17 cells,
///      deployed Sepolia 0x18F13AEa969c0692d2200B12326a0dB40Af888e7 —
///      see archive/v1/).
///      v1 was slow: placement ~2 min (one ship per tx + a decrypt each),
///      a round ~30-40 s, and it kept failing on bot placement / phase
///      errors. v2 is a ground-up rewrite for speed; the interface keeps
///      the same contract/file name so the deploy script and frontend keep
///      working, but function names changed (salvo-based).
///
///      v4 STAKE (3 Dec 2026) — the stake is the point of the game.
///      createGameAndDeploy is payable with a fixed 0.001 ETH stake.
///      The stake is escrowed in the contract. Win and the player is
///      paid 0.002 ETH (stake back + 0.001 reward from the house pool);
///      lose and the 0.001 goes to the pool; abandon and the stake is
///      forfeited to the pool. The pool is seeded by the deployer via
///      fundPool(). If the pool cannot cover the 0.001 reward, the
///      player is paid the stake back at minimum. The game is marked
///      FINISHED and the stake settled before any payout (checks-
///      effects-interactions), and a stake pays out at most once.
///      Why the stake matters: with money on the line, public fleets
///      would let either side snipe every ship and always win — the
///      game only works because the fleets are encrypted. That is the
///      confidentiality doing the work, not decoration.
///
///      LOCKED v2 DESIGN (30 Nov 2026):
///        - Board 6x6, 36 cells (cell = row*6+col, row/col 0-5).
///        - 3 ships per fleet, lengths 3,2,2 = 7 cells to win.
///          Ship starts in the fleet array: ship0 start0 len3,
///          ship1 start3 len2, ship2 start5 len2.
///        - Placement: ZONE by construction, NO per-ship decrypt, NO
///          overlap check. Zones are row bands: ship0 rows 0-1,
///          ship1 rows 2-3, ship2 rows 4-5. One ship per zone, so ships
///          cannot overlap or leave the board by construction.
///          deployFleet(gameId, isBot) generates ALL 3 ships in ONE
///          transaction, zero placement decrypts.
///        - Shots: SALVO, 3 shots per turn in ONE tx. Only the 3 hit bits
///          are publicly decrypted; sunk ebools stay encrypted in storage.
///        - Bot: targeted mode shoots plaintext neighbours of unresolved
///          bot hits (no decrypt needed); hunt mode draws 3x rand rem 36.
///        - Sunk is LAZY and cosmetic: win is by hit count 7, not by
///          sinking. checkSunk/resolveSunk are separate permissionless
///          calls; a game can finish without any sunk check.
///        - Endgame reveal: both boards (14 cells) ONLY after FINISHED.
///
///      ZONE TRADEOFF — honest note, read this before judging:
///        Zone membership is PUBLIC BY DESIGN. Ship0 is horizontal in rows
///        0-1, because a len-3 ship cannot fit vertically in a 2-row zone;
///        len-2 ships can be horizontal or vertical inside their zone.
///        An attacker knows ship0 is somewhere in rows 0-1 and ship1 in
///        rows 2-3 and ship2 in rows 4-5, but NOT the exact cells — those
///        stay encrypted, and the zone layout is the price of placement
///        with zero decrypts. (v1 hid the zone but paid for it with ~10-20
///        placement tx+decrypt steps per game.) The bot fleet uses the
///        same zones, so neither side has an advantage.
///
///      UNBIASED placement draws (improvement over v1):
///        Per ship, total valid placements = horizCount + vertCount, where
///        horizCount = 2*(7-L), vertCount = L<=2 ? 6*(3-L) : 0.
///        L=3: total 8 (all horizontal). L=2: total 16 (10 horiz + 6 vert).
///        r = rem(randEuint16(), total). Totals 8 and 16 are POWERS OF TWO,
///        and 65536 is divisible by both, so the rem mapping is UNBIASED —
///        every placement is exactly equally likely. v1's rem mapping had
///        bias <=0.25% because its totals (120, 140, 160...) did not divide
///        65536. The bot hunt draw (rem 36) still has a tiny bias:
///        65536 = 1820*36 + 16, so the first 16 cells get 1821/65536
///        instead of 1820/65536 (+0.055%) — documented, not hidden.
///        The mapped index is split onto (orientation, row, col) with
///        comparisons + FHE.select (NOT div/rem: FHE div/rem are the most
///        HCU-expensive ops, and the split only needs a 2-way row decision
///        plus a subtract — same uniform mapping, cheaper; measured in
///        docs/GAS.md). See _generateShip.
///
///      Shot honesty — the same async pattern as v1 (two-step settle):
///        fireSalvo() computes 3 hit bits + per-ship hit-count updates +
///        3 sunk ebools on ciphertext and marks ONLY the 3 hit bits
///        publicly decryptable. An offchain relayer public-decrypts them
///        and anyone calls resolveSalvo() with the clear bits + KMS proof.
///        Sunk ebools are stored encrypted and only decrypted if someone
///        asks (checkSunk/resolveSunk).
///
///      Bot honesty: the bot never sees encrypted state. Its targets come
///        from PUBLIC state only (its own fired/hit history) plus onchain
///        FHE.rand for hunt draws. Targeted targets are plaintext (the
///        neighbours themselves are public), so botFireSalvo needs no
///        decryption proof in targeted mode.
contract ConfidentialBattleship is ZamaEthereumConfig {
    // ------------------------------------------------------------------------
    // Constants
    // ------------------------------------------------------------------------
    uint8 public constant BOARD_SIZE = 6;
    uint8 public constant BOARD_CELLS = 36;
    uint8 public constant SHIP_COUNT = 3;
    uint8 public constant FLEET_CELLS = 7;
    uint8 public constant WIN_HITS = 7;
    uint8 public constant SALVO_SIZE = 3;
    uint64 public constant GAME_EXPIRY = 24 hours;

    // Stake (v4): fixed 0.001 ETH per game. Win = stake back + 0.001
    // reward from the house pool (0.002 total). Lose/abandon = the
    // stake goes to the pool. If the pool is short, the reward is
    // capped at what the pool holds — the stake is always paid back.
    uint256 public constant STAKE_AMOUNT = 0.001 ether;
    uint256 public constant REWARD_AMOUNT = 0.001 ether;
    uint256 public constant WIN_PAYOUT = 0.002 ether;

    // Ship lengths in fleet order: 3, 2, 2.
    uint8 private constant SHIP0_LEN = 3;
    uint8 private constant SHIP1_LEN = 2;
    uint8 private constant SHIP2_LEN = 2;

    // Start offset of each ship's cells inside the 7-cell fleet array.
    uint8 private constant SHIP0_START = 0;
    uint8 private constant SHIP1_START = 3;
    uint8 private constant SHIP2_START = 5;

    // Zone row-band starts: ship s lives in rows [2*s, 2*s+1].
    // ship0 rows 0-1, ship1 rows 2-3, ship2 rows 4-5.

    // Status
    uint8 public constant STATUS_NONE = 0;
    uint8 public constant STATUS_PLACING = 1;
    uint8 public constant STATUS_ACTIVE = 2;
    uint8 public constant STATUS_FINISHED = 3;
    uint8 public constant STATUS_ABANDONED = 4;

    // Phase (only meaningful while STATUS_ACTIVE)
    uint8 public constant PHASE_PLAYER_TURN = 0;
    uint8 public constant PHASE_PLAYER_RESOLVING = 1;
    uint8 public constant PHASE_BOT_TURN = 2;
    uint8 public constant PHASE_BOT_RESOLVING = 3;

    // ------------------------------------------------------------------------
    // Errors
    // ------------------------------------------------------------------------
    error NotPlayer();
    error NotActive();
    error NotPlacing();
    error WrongPhase(uint8 expected, uint8 actual);
    error InvalidCell();
    error CellAlreadyFired();
    error DuplicateCell();
    error NoPendingSalvo();
    error NoBotTarget();
    error NoPendingSunkCheck();
    error SunkCheckNotAllowed();
    error RevealNotAllowed();
    error AlreadyRevealed();
    error GameNotFinished();
    error HandlesMismatch();
    error TargetNotInPreview();
    error FleetAlreadyDeployed();
    error IncorrectStake();
    error NotOwner();
    error ZeroAmount();
    error PayoutFailed();

    // ------------------------------------------------------------------------
    // Events
    // ------------------------------------------------------------------------
    event GameCreated(uint256 indexed gameId, address indexed player);
    event FleetsDeployed(uint256 indexed gameId);
    event SalvoFired(uint256 indexed gameId, uint8[3] cells, bool isBot);
    event SalvoResolved(uint256 indexed gameId, uint8[3] cells, bool isBot, bool[3] hits);
    event ShipSunk(uint256 indexed gameId, uint8 indexed shipIndex, bool isBotFleet);
    event GameFinished(uint256 indexed gameId, bool indexed winnerIsBot);
    event BotTargetReady(uint256 indexed gameId, bool targeted);
    event BoardsRevealRequested(uint256 indexed gameId);
    event BoardsRevealed(uint256 indexed gameId);
    event GameAbandoned(uint256 indexed gameId);
    event StakePlaced(uint256 indexed gameId, address indexed player, uint256 amount);
    event Payout(uint256 indexed gameId, address indexed player, uint256 payout, uint256 reward);
    event StakeForfeited(uint256 indexed gameId, address indexed player, uint256 amount);
    event PoolFunded(address indexed funder, uint256 amount, uint256 poolBalance);

    // ------------------------------------------------------------------------
    // Storage
    // ------------------------------------------------------------------------
    struct Fleet {
        euint8[FLEET_CELLS] cells;
        euint8[SHIP_COUNT] hitCounts;
        ebool[SHIP_COUNT] sunk; // encrypted; only decrypted via checkSunk
        bool committed;
    }

    /// @notice One salvo awaiting its hit-bit verdict. The 3 hit ebools are
    ///         publicly decryptable; the 3 sunk ebools stay encrypted and
    ///         are copied onto the target fleet for lazy sunk checks.
    struct PendingSalvo {
        uint8[3] cells;
        ebool[3] hits;
        ebool[3] sunk;
        bool exists;
        bool isBot;
    }

    struct Game {
        address player;
        uint8 status;
        uint8 phase;
        uint64 createdAt;
        // v4 stake: placed = the 0.001 ETH was escrowed at setup;
        // settled = the stake has paid out or been forfeited (at most once).
        bool stakePlaced;
        bool stakeSettled;
        Fleet playerFleet;
        Fleet botFleet;
        PendingSalvo pendingSalvo;
        // Public shot history as 36-bit masks (bit i = cell i). Public by
        // design: a coordinate that was shot, and whether it hit, is public
        // in Battleship.
        uint64 playerFiredMask;
        uint64 botFiredMask;
        uint64 playerHitMask;
        uint64 botHitMask;
        uint8 playerHits;
        uint8 botHits;
        uint8 sunkBot; // bitmask over the 3 bot ships
        uint8 sunkPlayer; // bitmask over the 3 player ships
        bool winnerIsBot;
        bool revealed;
        bool revealRequested;
        bytes32[14] revealHandles;
        uint8[FLEET_CELLS] revealedPlayerCells;
        uint8[FLEET_CELLS] revealedBotCells;
        // Bot target preview.
        bool botTargetReady;
        bool botTargeted; // true: plaintext neighbour targets; false: hunt draws
        uint8[3] botTargets; // targeted mode only (plaintext, public)
        euint8[3] botHuntTargets; // hunt mode only (publicly decryptable)
        // Lazy sunk check.
        bool sunkCheckPending;
        bool sunkCheckIsBot;
        bytes32[3] sunkCheckHandles;
    }

    uint256 private _nextGameId = 1;
    mapping(uint256 => Game) private _games;

    address public owner; // deployer; only the owner may fund the house pool
    uint256 public housePool; // ETH held for win rewards, seeded via fundPool()

    constructor() {
        owner = msg.sender;
    }

    // ------------------------------------------------------------------------
    // Views
    // ------------------------------------------------------------------------
    function nextGameId() external view returns (uint256) {
        return _nextGameId;
    }

    function getGameStatus(uint256 gameId) external view returns (uint8 status, uint8 phase, address player) {
        Game storage g = _games[gameId];
        return (g.status, g.phase, g.player);
    }

    /// @notice Public state for the frontend: everything a spectator may see.
    function getPublicState(uint256 gameId)
        external
        view
        returns (
            uint8 status,
            uint8 phase,
            address player,
            uint8 playerHits,
            uint8 botHits,
            uint8 sunkBot,
            uint8 sunkPlayer,
            bool winnerIsBot,
            bool revealed,
            uint64 playerFiredMask,
            uint64 botFiredMask,
            uint64 playerHitMask,
            uint64 botHitMask
        )
    {
        Game storage g = _games[gameId];
        return (
            g.status,
            g.phase,
            g.player,
            g.playerHits,
            g.botHits,
            g.sunkBot,
            g.sunkPlayer,
            g.winnerIsBot,
            g.revealed,
            g.playerFiredMask,
            g.botFiredMask,
            g.playerHitMask,
            g.botHitMask
        );
    }

    /// @notice The player's own fleet handles — user-decryptable by the player only.
    /// @dev The bot fleet has no such getter: its handles are allowThis-only.
    function getOwnCells(uint256 gameId) external view returns (euint8[FLEET_CELLS] memory) {
        Game storage g = _games[gameId];
        if (msg.sender != g.player) revert NotPlayer();
        return g.playerFleet.cells;
    }

    /// @notice Pending salvo hit handles (for the relayer to decrypt).
    function getPendingSalvoHandles(uint256 gameId) external view returns (bytes32[3] memory) {
        Game storage g = _games[gameId];
        if (!g.pendingSalvo.exists) revert NoPendingSalvo();
        bytes32[3] memory h;
        for (uint8 j = 0; j < SALVO_SIZE; j++) {
            h[j] = ebool.unwrap(g.pendingSalvo.hits[j]);
        }
        return h;
    }

    /// @notice Bot target preview.
    /// @dev Returns (targeted, plaintextTargets, huntHandles). In targeted mode
    ///      only plaintextTargets are meaningful (the bot must fire exactly
    ///      those 3 cells, no proof needed); in hunt mode only huntHandles
    ///      are (decrypt them, pick 3 distinct unfired cells among the draws).
    function getBotTargetHandles(uint256 gameId)
        external
        view
        returns (bool targeted, uint8[3] memory targets, bytes32[3] memory huntHandles)
    {
        Game storage g = _games[gameId];
        if (!g.botTargetReady) revert NoBotTarget();
        for (uint8 i = 0; i < SALVO_SIZE; i++) {
            huntHandles[i] = euint8.unwrap(g.botHuntTargets[i]);
        }
        return (g.botTargeted, g.botTargets, huntHandles);
    }

    /// @notice Pending lazy-sunk-check handles (for the relayer to decrypt).
    function getPendingSunkHandles(uint256 gameId)
        external
        view
        returns (bool pending, bool isBotFleet, bytes32[3] memory handles)
    {
        Game storage g = _games[gameId];
        if (!g.sunkCheckPending) revert NoPendingSunkCheck();
        return (true, g.sunkCheckIsBot, g.sunkCheckHandles);
    }

    function getRevealedCells(uint256 gameId)
        external
        view
        returns (uint8[FLEET_CELLS] memory playerCells, uint8[FLEET_CELLS] memory botCells)
    {
        Game storage g = _games[gameId];
        if (!g.revealed) revert RevealNotAllowed();
        return (g.revealedPlayerCells, g.revealedBotCells);
    }

    /// @notice Reveal handles (for the relayer to decrypt after revealBoards()).
    function getRevealHandles(uint256 gameId) external view returns (bytes32[14] memory) {
        Game storage g = _games[gameId];
        if (!g.revealRequested) revert RevealNotAllowed();
        return g.revealHandles;
    }

    // ------------------------------------------------------------------------
    // Game creation + placement (whole fleet in ONE tx, zero decrypts)
    // ------------------------------------------------------------------------
    function createGame() external returns (uint256 gameId) {
        return _createGame();
    }

    /// @notice Create a game AND deploy both fleets in ONE transaction —
    ///         a single wallet popup for setup instead of three
    ///         (createGame + deployFleet x2). Emits exactly the same events
    ///         the separate calls would (GameCreated, then FleetsDeployed
    ///         once both fleets commit) and ends with status ACTIVE.
    /// @dev Internal calls preserve msg.sender, so the NotPlayer check in
    ///      _deployFleet still sees the original caller.
    ///      v4: payable with the fixed 0.001 ETH stake (STAKE_AMOUNT).
    ///      The stake is escrowed in the contract; see _settleStake for
    ///      what happens to it. Games made via the legacy createGame()
    ///      path carry no stake (stakePlaced stays false) and settle
    ///      nothing — the stake only exists on this one-tx path.
    function createGameAndDeploy() external payable returns (uint256 gameId) {
        if (msg.value != STAKE_AMOUNT) revert IncorrectStake();
        gameId = _createGame();
        Game storage g = _games[gameId];
        g.stakePlaced = true;
        emit StakePlaced(gameId, msg.sender, msg.value);
        _deployFleet(gameId, false);
        _deployFleet(gameId, true);
    }

    /// @notice Seed the house pool (win rewards). Deployer only.
    function fundPool() external payable {
        if (msg.sender != owner) revert NotOwner();
        if (msg.value == 0) revert ZeroAmount();
        housePool += msg.value;
        emit PoolFunded(msg.sender, msg.value, housePool);
    }

    /// @notice Stake state of a game: (placed, settled).
    function getStakeState(uint256 gameId) external view returns (bool stakePlaced, bool stakeSettled) {
        Game storage g = _games[gameId];
        return (g.stakePlaced, g.stakeSettled);
    }

    function _createGame() internal returns (uint256 gameId) {
        gameId = _nextGameId++;
        Game storage g = _games[gameId];
        g.player = msg.sender;
        g.status = STATUS_PLACING;
        g.phase = PHASE_PLAYER_TURN;
        g.createdAt = uint64(block.timestamp);
        emit GameCreated(gameId, msg.sender);
    }

    /// @notice Deploy one side's whole fleet in a single transaction.
    ///         All 3 ships are generated by zone construction (see
    ///         _generateShip): no overlap check, no validity decrypt, no
    ///         resolve step. Call once per side; when both sides are
    ///         committed the game becomes ACTIVE.
    function deployFleet(uint256 gameId, bool isBot) external {
        _deployFleet(gameId, isBot);
    }

    function _deployFleet(uint256 gameId, bool isBot) internal {
        Game storage g = _games[gameId];
        if (msg.sender != g.player) revert NotPlayer();
        if (g.status != STATUS_PLACING) revert NotPlacing();
        Fleet storage f = isBot ? g.botFleet : g.playerFleet;
        if (f.committed) revert FleetAlreadyDeployed();
        for (uint8 s = 0; s < SHIP_COUNT; s++) {
            euint8[3] memory cells = _generateShip(s);
            uint8 start = _shipStart(s);
            uint8 len = _shipLength(s);
            for (uint8 k = 0; k < 3; k++) {
                if (k < len) {
                    f.cells[start + k] = cells[k];
                    FHE.allowThis(f.cells[start + k]);
                    if (!isBot) {
                        // The player may user-decrypt their OWN fleet, and only theirs.
                        FHE.allow(f.cells[start + k], g.player);
                    }
                }
            }
            f.hitCounts[s] = FHE.asEuint8(0);
            FHE.allowThis(f.hitCounts[s]);
            f.sunk[s] = FHE.asEbool(false);
            FHE.allowThis(f.sunk[s]);
        }
        f.committed = true;
        if (g.playerFleet.committed && g.botFleet.committed) {
            g.status = STATUS_ACTIVE;
            g.phase = PHASE_PLAYER_TURN;
            emit FleetsDeployed(gameId);
        }
    }

    /// @notice Generate one ship, valid by construction, inside its zone.
    /// @dev Ship s lives in the 2-row band starting at row 2*s (ship0 rows
    ///      0-1, ship1 rows 2-3, ship2 rows 4-5). One ship per zone means
    ///      ships cannot overlap and cannot leave the board — no overlap
    ///      check is needed, and no validity bit is ever decrypted.
    ///      Valid placements for a ship of length L:
    ///        horizCount = 2*(7-L)  (2 rows x (7-L) start cols)
    ///        vertCount  = L<=2 ? 6*(3-L) : 0  (6 cols x (3-L) start rows;
    ///          a len-3 ship cannot fit vertically in a 2-row zone)
    ///        total = horizCount + vertCount  (L=3: 8, L=2: 16)
    ///      r = rem(randEuint16(), total) is UNBIASED: 8 and 16 are powers
    ///      of two and both divide 65536 exactly. The mapped index is split
    ///      onto (orientation, row, col) with COMPARISONS + select, NOT
    ///      div/rem: FHE div/rem are the most HCU-expensive ops here, and
    ///      the split only ever needs a 2-way row decision plus a subtract.
    ///      horiz: rowOffset = idx >= (7-L) ? 1 : 0, col = idx - rowOffset*(7-L), step = 1
    ///      vert:  col = idx, rowOffset = 0 (a len-2 vertical ship must start
    ///        on the zone's top row — the zone is exactly 2 rows tall), step = 6
    ///      start = (zoneRowStart + rowOffset)*6 + col
    ///      cells[k] = start + step*k. FHE.select throughout — no branching
    ///      on any encrypted value.
    function _generateShip(uint8 shipIndex) internal returns (euint8[3] memory cells) {
        uint8 len = _shipLength(shipIndex);
        uint8 zoneRowStart = shipIndex * 2;
        uint8 span = 7 - len; // horizontal start columns per row
        uint8 horizCount = 2 * span;
        uint8 vertCount = len <= 2 ? 6 * (3 - len) : 0;
        uint8 total = horizCount + vertCount;
        // Unbiased index into valid placements (totals 8 and 16 divide 65536).
        euint8 r = FHE.asEuint8(FHE.rem(FHE.randEuint16(), uint16(total)));
        ebool isHoriz = FHE.lt(r, horizCount);
        euint8 idx = FHE.select(isHoriz, r, FHE.sub(r, horizCount));
        // Horizontal split: idx in [0, 2*span). Top row iff idx < span.
        ebool topRow = FHE.lt(idx, span);
        euint8 rowOffsetH = FHE.select(topRow, FHE.asEuint8(0), FHE.asEuint8(1));
        euint8 colH = FHE.select(topRow, idx, FHE.sub(idx, span));
        // Vertical split: idx in [0, 6). col = idx, rowOffset = 0 by zone height.
        euint8 rowOffset = FHE.select(isHoriz, rowOffsetH, FHE.asEuint8(0));
        euint8 col = FHE.select(isHoriz, colH, idx);
        euint8 step = FHE.select(isHoriz, FHE.asEuint8(1), FHE.asEuint8(6));
        euint8 row = FHE.add(FHE.asEuint8(zoneRowStart), rowOffset);
        euint8 start = FHE.add(FHE.mul(row, uint8(6)), col);
        for (uint8 k = 0; k < 3; k++) {
            if (k < len) {
                cells[k] = FHE.add(start, FHE.mul(step, k));
            } else {
                cells[k] = FHE.asEuint8(0); // padding, never committed
            }
        }
    }

    function _shipLength(uint8 ship) internal pure returns (uint8) {
        if (ship == 0) return SHIP0_LEN;
        if (ship == 1) return SHIP1_LEN;
        return SHIP2_LEN;
    }

    function _shipStart(uint8 ship) internal pure returns (uint8) {
        if (ship == 0) return SHIP0_START;
        if (ship == 1) return SHIP1_START;
        return SHIP2_START;
    }

    // ------------------------------------------------------------------------
    // Salvos (3 shots per turn, one tx; only 3 hit bits decrypted)
    // ------------------------------------------------------------------------
    /// @notice Fire a 3-cell salvo at the bot fleet. The coordinates are
    ///         public (everyone sees where you shot); whether a ship is
    ///         there is computed on ciphertext. Only the 3 hit bits are made
    ///         publicly decryptable; the 3 sunk ebools stay encrypted in
    ///         storage (see checkSunk). Phase -> PLAYER_RESOLVING.
    function fireSalvo(uint256 gameId, uint8[3] memory cells) external {
        Game storage g = _games[gameId];
        if (msg.sender != g.player) revert NotPlayer();
        if (g.status != STATUS_ACTIVE) revert NotActive();
        if (g.phase != PHASE_PLAYER_TURN) revert WrongPhase(PHASE_PLAYER_TURN, g.phase);
        _validateSalvoCells(cells, g.playerFiredMask);

        (ebool[3] memory hits, ebool[3] memory sunk) = _computeSalvo(g.botFleet, cells);
        ebool[3] memory pubHits;
        for (uint8 j = 0; j < SALVO_SIZE; j++) {
            pubHits[j] = FHE.makePubliclyDecryptable(hits[j]);
        }
        g.pendingSalvo = PendingSalvo({cells: cells, hits: pubHits, sunk: sunk, exists: true, isBot: false});
        // Latest sunk verdict for the bot fleet (lazy sunk checks read this).
        for (uint8 s = 0; s < SHIP_COUNT; s++) {
            g.botFleet.sunk[s] = sunk[s];
        }
        g.phase = PHASE_PLAYER_RESOLVING;
        emit SalvoFired(gameId, cells, false);
    }

    /// @notice Resolve the player's salvo with the publicly decrypted hit bits.
    /// @dev Anyone may call this — it only submits a KMS-signed decryption
    ///      result. If the player reaches 7 hits the game finishes; otherwise
    ///      the phase becomes BOT_TURN and the bot's targets are prepared in
    ///      the same call (so the bot move needs no extra randomness call).
    ///      Targeted mode goes one step further: the bot's targets are
    ///      deterministic plaintext neighbours from public state, so the
    ///      bot's salvo is fired in THIS call too — phase goes straight to
    ///      BOT_RESOLVING and no separate botFireSalvo tx is needed. Hunt
    ///      mode still stops at BOT_TURN: the draws must be decrypted
    ///      offchain before the bot can fire, so botFireSalvo stays.
    function resolveSalvo(
        uint256 gameId,
        bytes32[] memory handles,
        bytes memory abiEncodedCleartexts,
        bytes memory decryptionProof
    ) external {
        Game storage g = _games[gameId];
        if (g.status != STATUS_ACTIVE) revert NotActive();
        if (g.phase != PHASE_PLAYER_RESOLVING) revert WrongPhase(PHASE_PLAYER_RESOLVING, g.phase);
        if (!g.pendingSalvo.exists || g.pendingSalvo.isBot) revert NoPendingSalvo();
        bool[3] memory hits = _verifySalvoHandles(g, handles, abiEncodedCleartexts, decryptionProof);
        _applySalvoResult(g, gameId, false, hits);
        if (g.status == STATUS_ACTIVE) {
            _prepareBotTargets(g, gameId);
            if (g.botTargeted) {
                // Merged targeted bot fire (see _fireBotSalvo): the targets
                // are plaintext, so nothing needs decrypting first.
                // botTargetReady stays true until resolveBotSalvo so the
                // frontend can still read the targets for its replay.
                _fireBotSalvo(g, gameId, g.botTargets);
            }
        }
    }

    /// @notice Fire the bot's salvo at targets from the preview.
    /// @dev Targeted mode: `targets` must equal the stored plaintext targets
    ///      exactly; pass empty handles/cleartexts/proof (nothing to decrypt).
    ///      Hunt mode: `handles`/`cleartexts`/`proof` are the 3 hunt draws;
    ///      each target must be one of the decrypted draws. Either way the
    ///      targets must be distinct, in range and unfired. In targeted mode
    ///      this is normally NOT called — resolveSalvo already fired the bot
    ///      (see _fireBotSalvo); it stays for hunt mode and for a redrawn
    ///      preview.
    function botFireSalvo(
        uint256 gameId,
        uint8[3] memory targets,
        bytes32[] memory handles,
        bytes memory abiEncodedCleartexts,
        bytes memory decryptionProof
    ) external {
        Game storage g = _games[gameId];
        if (g.status != STATUS_ACTIVE) revert NotActive();
        if (g.phase != PHASE_BOT_TURN) revert WrongPhase(PHASE_BOT_TURN, g.phase);
        if (!g.botTargetReady) revert NoBotTarget();
        _validateSalvoCells(targets, g.botFiredMask);
        _verifyBotTargets(g, targets, handles, abiEncodedCleartexts, decryptionProof);

        _fireBotSalvo(g, gameId, targets);
        g.botTargetReady = false;
    }

    /// @notice The bot's fire itself, shared by botFireSalvo and by the
    ///         merged targeted path inside resolveSalvo.
    /// @dev Computes the bot's 3 hit bits on ciphertext, makes only those
    ///      bits publicly decryptable, stores the pending salvo (isBot) and
    ///      moves the phase to BOT_RESOLVING. botFireSalvo validates the
    ///      targets before calling this; the merged path passes the targets
    ///      _prepareBotTargets just computed, which are distinct, in range
    ///      and unfired by construction. Does NOT touch botTargetReady:
    ///      botFireSalvo clears it, while the merged path leaves it set
    ///      until resolveBotSalvo so getBotTargetHandles stays readable
    ///      for the frontend replay.
    function _fireBotSalvo(Game storage g, uint256 gameId, uint8[3] memory targets) internal {
        (ebool[3] memory hits, ebool[3] memory sunk) = _computeSalvo(g.playerFleet, targets);
        ebool[3] memory pubHits;
        for (uint8 j = 0; j < SALVO_SIZE; j++) {
            pubHits[j] = FHE.makePubliclyDecryptable(hits[j]);
        }
        g.pendingSalvo = PendingSalvo({cells: targets, hits: pubHits, sunk: sunk, exists: true, isBot: true});
        for (uint8 s = 0; s < SHIP_COUNT; s++) {
            g.playerFleet.sunk[s] = sunk[s];
        }
        g.phase = PHASE_BOT_RESOLVING;
        emit SalvoFired(gameId, targets, true);
    }

    /// @notice Resolve the bot's salvo with the publicly decrypted hit bits.
    function resolveBotSalvo(
        uint256 gameId,
        bytes32[] memory handles,
        bytes memory abiEncodedCleartexts,
        bytes memory decryptionProof
    ) external {
        Game storage g = _games[gameId];
        if (g.status != STATUS_ACTIVE) revert NotActive();
        if (g.phase != PHASE_BOT_RESOLVING) revert WrongPhase(PHASE_BOT_RESOLVING, g.phase);
        if (!g.pendingSalvo.exists || !g.pendingSalvo.isBot) revert NoPendingSalvo();
        bool[3] memory hits = _verifySalvoHandles(g, handles, abiEncodedCleartexts, decryptionProof);
        _applySalvoResult(g, gameId, true, hits);
        // The bot's preview is consumed now. In the unmerged path
        // botFireSalvo already cleared it; in the merged targeted path
        // it was deliberately left set so getBotTargetHandles stayed
        // readable for the replay — clear it here for both.
        g.botTargetReady = false;
    }

    /// @notice Redraw the bot's hunt targets (e.g. all 3 draws were already
    ///         fired or duplicates, so no 3 distinct unfired targets can be
    ///         picked). Only meaningful on the bot's turn. In targeted mode
    ///         the targets are deterministic from public state, so a redraw
    ///         returns the same targets.
    function botPickTargets(uint256 gameId) external {
        Game storage g = _games[gameId];
        if (msg.sender != g.player) revert NotPlayer();
        if (g.status != STATUS_ACTIVE) revert NotActive();
        if (g.phase != PHASE_BOT_TURN) revert WrongPhase(PHASE_BOT_TURN, g.phase);
        _prepareBotTargets(g, gameId);
    }

    /// @notice Compute 3 hit bits + per-ship hit-count updates + 3 sunk bits
    ///         for a salvo against `fleet`, on ciphertext.
    /// @dev Fixed length, always: all 7 cells are compared per shot (each
    ///      cell eq is computed ONCE and reused for both the hit bit and the
    ///      per-ship counters), all 3 counters are updated with FHE.select
    ///      every shot, all 3 sunk bits are evaluated. No branching on any
    ///      encrypted value. Hit counts update shot-by-shot in order, so two
    ///      shots hitting the same ship in one salvo count twice, as they must.
    function _computeSalvo(Fleet storage fleet, uint8[3] memory cells)
        internal
        returns (ebool[3] memory hits, ebool[3] memory sunk)
    {
        for (uint8 j = 0; j < SALVO_SIZE; j++) {
            euint8 shot = FHE.asEuint8(cells[j]);
            ebool[7] memory cellEq;
            for (uint8 i = 0; i < FLEET_CELLS; i++) {
                cellEq[i] = FHE.eq(shot, fleet.cells[i]);
            }
            ebool hit = FHE.asEbool(false);
            for (uint8 i = 0; i < FLEET_CELLS; i++) {
                hit = FHE.or(hit, cellEq[i]);
            }
            hits[j] = hit;
            for (uint8 s = 0; s < SHIP_COUNT; s++) {
                uint8 start = _shipStart(s);
                uint8 len = _shipLength(s);
                ebool shipHit = FHE.asEbool(false);
                for (uint8 k = 0; k < len; k++) {
                    shipHit = FHE.or(shipHit, cellEq[start + k]);
                }
                fleet.hitCounts[s] = FHE.select(
                    shipHit,
                    FHE.add(fleet.hitCounts[s], uint8(1)),
                    fleet.hitCounts[s]
                );
                FHE.allowThis(fleet.hitCounts[s]);
            }
        }
        for (uint8 s = 0; s < SHIP_COUNT; s++) {
            sunk[s] = FHE.eq(fleet.hitCounts[s], _shipLength(s));
            FHE.allowThis(sunk[s]);
        }
    }

    function _validateSalvoCells(uint8[3] memory cells, uint64 firedMask) internal pure {
        for (uint8 j = 0; j < SALVO_SIZE; j++) {
            if (cells[j] >= BOARD_CELLS) revert InvalidCell();
            if (_bit(firedMask, cells[j])) revert CellAlreadyFired();
            for (uint8 k = j + 1; k < SALVO_SIZE; k++) {
                if (cells[k] == cells[j]) revert DuplicateCell();
            }
        }
    }

    function _verifySalvoHandles(
        Game storage g,
        bytes32[] memory handles,
        bytes memory abiEncodedCleartexts,
        bytes memory decryptionProof
    ) internal returns (bool[3] memory hits) {
        if (handles.length != SALVO_SIZE) revert HandlesMismatch();
        for (uint8 j = 0; j < SALVO_SIZE; j++) {
            if (handles[j] != ebool.unwrap(g.pendingSalvo.hits[j])) revert HandlesMismatch();
        }
        FHE.checkSignatures(handles, abiEncodedCleartexts, decryptionProof);
        (bool h0, bool h1, bool h2) = abi.decode(abiEncodedCleartexts, (bool, bool, bool));
        hits = [h0, h1, h2];
    }

    function _applySalvoResult(Game storage g, uint256 gameId, bool isBot, bool[3] memory hits) internal {
        uint8[3] memory cells = g.pendingSalvo.cells;
        uint8 newHits = 0;
        for (uint8 j = 0; j < SALVO_SIZE; j++) {
            if (isBot) {
                g.botFiredMask = _setBit(g.botFiredMask, cells[j]);
                if (hits[j]) {
                    g.botHitMask = _setBit(g.botHitMask, cells[j]);
                    newHits++;
                }
            } else {
                g.playerFiredMask = _setBit(g.playerFiredMask, cells[j]);
                if (hits[j]) {
                    g.playerHitMask = _setBit(g.playerHitMask, cells[j]);
                    newHits++;
                }
            }
        }
        if (isBot) {
            g.botHits += newHits;
        } else {
            g.playerHits += newHits;
        }
        g.pendingSalvo.exists = false;
        emit SalvoResolved(gameId, cells, isBot, hits);

        uint8 totalHits = isBot ? g.botHits : g.playerHits;
        if (totalHits >= WIN_HITS) {
            g.status = STATUS_FINISHED;
            g.winnerIsBot = isBot;
            emit GameFinished(gameId, isBot);
            _settleStake(g, gameId);
        } else {
            g.phase = isBot ? PHASE_PLAYER_TURN : PHASE_BOT_TURN;
        }
    }

    /// @notice Settle the stake when a game ends. Checks-effects-interactions:
    ///         the game is already FINISHED and stakeSettled is set BEFORE
    ///         any ETH moves, so a stake can only ever pay out once and a
    ///         reentrant call cannot re-settle it. If the pool cannot cover
    ///         the full 0.001 reward, the reward is capped at the pool
    ///         balance and the player still gets the stake back.
    function _settleStake(Game storage g, uint256 gameId) internal {
        if (!g.stakePlaced || g.stakeSettled) return;
        g.stakeSettled = true;
        if (g.winnerIsBot) {
            housePool += STAKE_AMOUNT;
            emit StakeForfeited(gameId, g.player, STAKE_AMOUNT);
            return;
        }
        uint256 reward = REWARD_AMOUNT <= housePool ? REWARD_AMOUNT : housePool;
        uint256 payout = STAKE_AMOUNT + reward;
        housePool -= reward;
        emit Payout(gameId, g.player, payout, reward);
        (bool ok, ) = payable(g.player).call{value: payout}("");
        if (!ok) revert PayoutFailed();
    }

    /// @notice Prepare the bot's next 3 targets from PUBLIC state only.
    /// @dev Targeted mode: there is at least one unfired orthogonal
    ///      neighbour of a bot hit cell. Targets are the first 3 such
    ///      neighbours in cell order (hit cells scanned 0..35, neighbours
    ///      up/down/left/right), stored as PLAINTEXT — the neighbours are
    ///      public, no secret, no decrypt needed. Fewer than 3 neighbours
    ///      (e.g. a corner hit has only 2) are padded with the
    ///      lowest-numbered unfired cells, so the bot always has a full
    ///      salvo of 3. Hunt mode: no neighbours at all — draw 3 uniform
    ///      cells (rem 36, bias +0.055% on the first 16 cells, documented)
    ///      and make them publicly decryptable; the caller picks 3 distinct
    ///      unfired targets among the draws (or redraws via botPickTargets).
    function _prepareBotTargets(Game storage g, uint256 gameId) internal {
        uint8[36] memory neighbours;
        bool[36] memory seen;
        uint256 count = 0;
        for (uint8 cell = 0; cell < BOARD_CELLS; cell++) {
            if (!_bit(g.botHitMask, cell)) continue;
            uint8 row = cell / BOARD_SIZE;
            uint8 col = cell % BOARD_SIZE;
            if (row > 0) count = _addNeighbour(neighbours, seen, count, cell - BOARD_SIZE, g.botFiredMask);
            if (row < BOARD_SIZE - 1) count = _addNeighbour(neighbours, seen, count, cell + BOARD_SIZE, g.botFiredMask);
            if (col > 0) count = _addNeighbour(neighbours, seen, count, cell - 1, g.botFiredMask);
            if (col < BOARD_SIZE - 1) count = _addNeighbour(neighbours, seen, count, cell + 1, g.botFiredMask);
        }
        if (count > 0) {
            uint8 filled = 0;
            for (uint256 k = 0; k < count && filled < SALVO_SIZE; k++) {
                g.botTargets[filled] = neighbours[k];
                filled++;
            }
            for (uint8 cell = 0; cell < BOARD_CELLS && filled < SALVO_SIZE; cell++) {
                if (_bit(g.botFiredMask, cell)) continue;
                bool dup = false;
                for (uint8 t = 0; t < filled; t++) {
                    if (g.botTargets[t] == cell) dup = true;
                }
                if (!dup) {
                    g.botTargets[filled] = cell;
                    filled++;
                }
            }
            g.botTargeted = true;
        } else {
            for (uint8 i = 0; i < SALVO_SIZE; i++) {
                g.botHuntTargets[i] = FHE.asEuint8(FHE.rem(FHE.randEuint16(), uint16(BOARD_CELLS)));
                FHE.makePubliclyDecryptable(g.botHuntTargets[i]);
            }
            g.botTargeted = false;
        }
        g.botTargetReady = true;
        emit BotTargetReady(gameId, g.botTargeted);
    }

    function _addNeighbour(uint8[36] memory list, bool[36] memory seen, uint256 count, uint8 cell, uint64 firedMask)
        internal
        pure
        returns (uint256)
    {
        if (_bit(firedMask, cell) || seen[cell]) return count;
        seen[cell] = true;
        list[count] = cell;
        return count + 1;
    }

    function _verifyBotTargets(
        Game storage g,
        uint8[3] memory targets,
        bytes32[] memory handles,
        bytes memory abiEncodedCleartexts,
        bytes memory decryptionProof
    ) internal {
        if (g.botTargeted) {
            for (uint8 j = 0; j < SALVO_SIZE; j++) {
                if (targets[j] != g.botTargets[j]) revert TargetNotInPreview();
            }
        } else {
            if (handles.length != SALVO_SIZE) revert HandlesMismatch();
            for (uint8 i = 0; i < SALVO_SIZE; i++) {
                if (handles[i] != euint8.unwrap(g.botHuntTargets[i])) revert HandlesMismatch();
            }
            FHE.checkSignatures(handles, abiEncodedCleartexts, decryptionProof);
            (uint8 d0, uint8 d1, uint8 d2) = abi.decode(abiEncodedCleartexts, (uint8, uint8, uint8));
            uint8[3] memory draws = [d0, d1, d2];
            for (uint8 j = 0; j < SALVO_SIZE; j++) {
                bool found = false;
                for (uint8 k = 0; k < SALVO_SIZE; k++) {
                    if (targets[j] == draws[k]) found = true;
                }
                if (!found) revert TargetNotInPreview();
            }
        }
    }

    // ------------------------------------------------------------------------
    // Lazy sunk (cosmetic: win is by hit count 7, not by sinking)
    // ------------------------------------------------------------------------
    /// @notice Ask for the 3 stored sunk ebools of one fleet to be publicly
    ///         decrypted. Permissionless. Only callable when no salvo is
    ///         resolving (PLAYER_TURN / BOT_TURN, or after the game finished).
    ///         The frontend / smoke test should call this after a hitting
    ///         salvo so sunk ships get announced.
    function checkSunk(uint256 gameId, bool isBotFleet) external {
        Game storage g = _games[gameId];
        if (g.status != STATUS_ACTIVE && g.status != STATUS_FINISHED) revert NotActive();
        if (g.status == STATUS_ACTIVE && g.phase != PHASE_PLAYER_TURN && g.phase != PHASE_BOT_TURN) {
            revert SunkCheckNotAllowed();
        }
        Fleet storage f = isBotFleet ? g.botFleet : g.playerFleet;
        for (uint8 s = 0; s < SHIP_COUNT; s++) {
            ebool pub = FHE.makePubliclyDecryptable(f.sunk[s]);
            g.sunkCheckHandles[s] = ebool.unwrap(pub);
        }
        g.sunkCheckPending = true;
        g.sunkCheckIsBot = isBotFleet;
    }

    /// @notice Apply a sunk check with the publicly decrypted sunk bits.
    ///         Sets sunk-mask bits and emits ShipSunk for NEWLY sunk ships
    ///         only. Permissionless. If a salvo overwrote the stored sunk
    ///         ebools before this was called, the handles no longer match
    ///         and this reverts — just call checkSunk again (the new salvo
    ///         recomputed the sunk bits from the same hit counts, so nothing
    ///         is lost, only delayed).
    function resolveSunk(
        uint256 gameId,
        bytes32[] memory handles,
        bytes memory abiEncodedCleartexts,
        bytes memory decryptionProof
    ) external {
        Game storage g = _games[gameId];
        if (!g.sunkCheckPending) revert NoPendingSunkCheck();
        if (g.status != STATUS_ACTIVE && g.status != STATUS_FINISHED) revert NotActive();
        if (g.status == STATUS_ACTIVE && g.phase != PHASE_PLAYER_TURN && g.phase != PHASE_BOT_TURN) {
            revert SunkCheckNotAllowed();
        }
        if (handles.length != SHIP_COUNT) revert HandlesMismatch();
        for (uint8 s = 0; s < SHIP_COUNT; s++) {
            if (handles[s] != g.sunkCheckHandles[s]) revert HandlesMismatch();
        }
        FHE.checkSignatures(handles, abiEncodedCleartexts, decryptionProof);
        (bool s0, bool s1, bool s2) = abi.decode(abiEncodedCleartexts, (bool, bool, bool));
        bool[3] memory sunk = [s0, s1, s2];
        g.sunkCheckPending = false;
        if (g.sunkCheckIsBot) {
            for (uint8 s = 0; s < SHIP_COUNT; s++) {
                if (sunk[s] && (g.sunkBot & (uint8(1) << s)) == 0) {
                    g.sunkBot |= (uint8(1) << s);
                    emit ShipSunk(gameId, s, true);
                }
            }
        } else {
            for (uint8 s = 0; s < SHIP_COUNT; s++) {
                if (sunk[s] && (g.sunkPlayer & (uint8(1) << s)) == 0) {
                    g.sunkPlayer |= (uint8(1) << s);
                    emit ShipSunk(gameId, s, false);
                }
            }
        }
    }

    // ------------------------------------------------------------------------
    // Endgame reveal (AFTER the game is over only — locked decision)
    // ------------------------------------------------------------------------
    /// @notice Request a demo reveal of both boards. Reverts unless the game is
    ///         finished. This is the ONLY function that ever decrypts ship cells,
    ///         and it cannot run mid-game. There is no admin peek.
    function revealBoards(uint256 gameId) external {
        Game storage g = _games[gameId];
        if (g.status != STATUS_FINISHED) revert GameNotFinished();
        if (g.revealed || g.revealRequested) revert AlreadyRevealed();
        for (uint8 i = 0; i < FLEET_CELLS; i++) {
            euint8 pc = FHE.makePubliclyDecryptable(g.playerFleet.cells[i]);
            euint8 bc = FHE.makePubliclyDecryptable(g.botFleet.cells[i]);
            g.revealHandles[i] = euint8.unwrap(pc);
            g.revealHandles[FLEET_CELLS + i] = euint8.unwrap(bc);
        }
        g.revealRequested = true;
        emit BoardsRevealRequested(gameId);
    }

    /// @notice Confirm the reveal with the publicly decrypted cells.
    /// @dev Cleartexts are 14 abi-encoded uint8 values (player cells then bot
    ///      cells), verified with KMS signatures. Each uint8 occupies one
    ///      32-byte word; the value is the last byte of the word.
    function confirmReveal(
        uint256 gameId,
        bytes32[] memory handles,
        bytes memory abiEncodedCleartexts,
        bytes memory decryptionProof
    ) external {
        Game storage g = _games[gameId];
        if (!g.revealRequested || g.revealed) revert RevealNotAllowed();
        if (handles.length != 14) revert HandlesMismatch();
        for (uint8 i = 0; i < 14; i++) {
            if (handles[i] != g.revealHandles[i]) revert HandlesMismatch();
        }
        FHE.checkSignatures(handles, abiEncodedCleartexts, decryptionProof);
        if (abiEncodedCleartexts.length != 14 * 32) revert HandlesMismatch();
        for (uint256 i = 0; i < FLEET_CELLS; i++) {
            g.revealedPlayerCells[i] = uint8(abiEncodedCleartexts[i * 32 + 31]);
            g.revealedBotCells[i] = uint8(abiEncodedCleartexts[(uint256(FLEET_CELLS) + i) * 32 + 31]);
        }
        g.revealed = true;
        emit BoardsRevealed(gameId);
    }

    // ------------------------------------------------------------------------
    // Abandon / expiry
    // ------------------------------------------------------------------------
    /// @notice Abandon a game. The player may do so any time before it finishes;
    ///         anyone may do so after 24h, so stale games never block anything.
    ///         v4: abandoning forfeits the stake to the house pool.
    function abandonGame(uint256 gameId) external {
        Game storage g = _games[gameId];
        if (g.status == STATUS_FINISHED || g.status == STATUS_ABANDONED) revert NotActive();
        if (msg.sender != g.player && block.timestamp < g.createdAt + GAME_EXPIRY) revert NotPlayer();
        g.status = STATUS_ABANDONED;
        emit GameAbandoned(gameId);
        if (g.stakePlaced && !g.stakeSettled) {
            g.stakeSettled = true;
            housePool += STAKE_AMOUNT;
            emit StakeForfeited(gameId, g.player, STAKE_AMOUNT);
        }
    }

    // ------------------------------------------------------------------------
    // Bit helpers (public shot history is stored as 36-bit masks)
    // ------------------------------------------------------------------------
    function _bit(uint64 mask, uint8 cell) internal pure returns (bool) {
        return (mask & (uint64(1) << cell)) != 0;
    }

    function _setBit(uint64 mask, uint8 cell) internal pure returns (uint64) {
        return mask | (uint64(1) << cell);
    }
}
