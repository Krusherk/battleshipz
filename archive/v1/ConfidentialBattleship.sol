// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.27;

import {FHE, ebool, euint8, euint16} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";

/// @title ConfidentialBattleship
/// @notice 10x10 Battleship vs a bot, on Zama FHEVM (Sepolia).
///         Ship positions are encrypted (sparse euint8 cell indices, 17 per fleet).
///         A shot only ever decrypts ONE bit (hit/miss) plus the sunk bits of the
///         five ships. Positions are never decrypted during play.
/// @dev Zama Developer Program Mainnet Season 5 — Confidential Gaming.
///      Locked design (30 Nov 2026):
///        - 10x10 board, classic 5-ship fleet (Carrier 5, Battleship 4, Cruiser 3,
///          Submarine 3, Destroyer 2 = 17 cells).
///        - Placement is CONTRACT-RANDOM only (Auto Deploy). No player placement.
///        - Vs Bot ONLY. No 2-player mode in this version.
///        - FREE play. No stakes, no ERC-7984 token.
///        - Endgame reveal: both boards are revealed ONLY after the game is over,
///          for demo replay. revealBoards() reverts mid-game and there is no
///          admin peek function anywhere in this contract.
///
///      Placement honesty — why rejection sampling, and why it is async:
///        A valid fleet must be straight, in-bounds and non-overlapping, but the
///        positions are encrypted, so the contract cannot branch on whether a
///        random draw was valid. Placement is therefore ONE SHIP PER
///        TRANSACTION: each ship is drawn as an index into the set of
///        *valid* placements for that ship (see _generateShip): a 16-bit
///        FHE.rand draw is mapped with rem(total) onto [0,total), then split
///        with plaintext div/rem onto (orientation, row, col), which is valid
///        by construction for ANY mapped value. The rem mapping has a small
///        documented bias (<=0.25%, see _generateShip); the only thing that
///        can still fail is overlap with already-placed ships, which is
///        computed on ciphertext and reduced to ONE ebool. That ebool is made
///        publicly decryptable; the caller submits the clear bit (with KMS
///        signatures, via FHE.checkSignatures) and the contract either commits
///        the ship or redraws it. The decrypted bit leaks only "this random
///        ship overlapped / did not overlap" — nothing about where any ship
///        is. Overlap rejection sampling makes the accepted ship uniform over
///        non-overlapping placements. A whole fleet in one tx was tried first
///        and reverts with HCUTransactionLimitExceeded (136 pairwise eq in one
///        tx); per-ship placement is the measured fix, worst case 30 eq.
///
///      Shot honesty — the same async pattern (Cipher21's two-step settle):
///        fire() computes hit + per-ship sunk bits on ciphertext and marks
///        them publicly decryptable. An offchain relayer public-decrypts them
///        and anyone calls resolveShot() with the clear values + KMS proof.
///        One bit per shot, never a board cell.
///
///      Bot honesty: the bot never sees encrypted state. Its target is chosen
///        from PUBLIC state only (its own fired/hit history) with onchain
///        FHE.rand. In "target" mode it shoots an unfired neighbour of a
///        random unresolved hit; in "hunt" mode it draws 4 uniform random
///        cells and the caller picks the first unfired one. The bot's moves
///        are ordinary onchain transactions, paid for by whoever calls them.
contract ConfidentialBattleship is ZamaEthereumConfig {
    // ------------------------------------------------------------------------
    // Constants
    // ------------------------------------------------------------------------
    uint8 public constant BOARD_CELLS = 100;
    uint8 public constant SHIP_COUNT = 5;
    uint8 public constant FLEET_CELLS = 17;
    uint8 public constant MAX_PLACEMENT_ATTEMPTS = 60;
    uint64 public constant GAME_EXPIRY = 24 hours;

    // Ship lengths in fleet order: Carrier, Battleship, Cruiser, Submarine, Destroyer.
    uint8 private constant SHIP0_LEN = 5;
    uint8 private constant SHIP1_LEN = 4;
    uint8 private constant SHIP2_LEN = 3;
    uint8 private constant SHIP3_LEN = 3;
    uint8 private constant SHIP4_LEN = 2;

    // Start offset of each ship's cells inside the 17-cell fleet array.
    uint8 private constant SHIP0_START = 0;
    uint8 private constant SHIP1_START = 5;
    uint8 private constant SHIP2_START = 9;
    uint8 private constant SHIP3_START = 12;
    uint8 private constant SHIP4_START = 15;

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
    error NoPendingFleet();
    error NoPendingShot();
    error NoBotTarget();
    error RevealNotAllowed();
    error AlreadyRevealed();
    error GameNotFinished();
    error TooManyPlacementAttempts();
    error HandlesMismatch();
    error TargetNotInPreview();

    // ------------------------------------------------------------------------
    // Events
    // ------------------------------------------------------------------------
    event GameCreated(uint256 indexed gameId, address indexed player);
    event FleetCandidate(uint256 indexed gameId, bool indexed isBot, uint256 attempt);
    event ShipPlaced(uint256 indexed gameId, bool indexed isBot, uint8 indexed shipIndex);
    event FleetsDeployed(uint256 indexed gameId);
    event ShotFired(uint256 indexed gameId, uint8 indexed cell, bool isBot);
    event ShotResolved(uint256 indexed gameId, uint8 indexed cell, bool isBot, bool hit);
    event ShipSunk(uint256 indexed gameId, uint8 indexed shipIndex, bool isBotFleet);
    event GameFinished(uint256 indexed gameId, bool indexed winnerIsBot);
    event BotTargetReady(uint256 indexed gameId, bool targeted);
    event BoardsRevealRequested(uint256 indexed gameId);
    event BoardsRevealed(uint256 indexed gameId);
    event GameAbandoned(uint256 indexed gameId);

    // ------------------------------------------------------------------------
    // Storage
    // ------------------------------------------------------------------------
    struct Fleet {
        euint8[FLEET_CELLS] cells;
        euint8[SHIP_COUNT] hitCounts;
        bool committed;
        uint8 placedShips; // ships committed so far (0..5) during placement
    }

    /// @notice One ship awaiting a validity verdict. Placement is one ship per
    ///         transaction: a whole fleet in one tx exceeds the per-tx HCU
    ///         limit (measured: 136 pairwise eq + mapping ops in one tx
    ///         reverts with HCUTransactionLimitExceeded in mock mode).
    ///         Per ship the worst case is 30 eq (last ship vs 15 placed cells).
    struct PendingShip {
        euint8[5] cells; // only the first `len` entries are meaningful
        uint8 len;
        uint8 shipIndex;
        ebool valid;
        bool exists;
    }

    struct PendingShot {
        uint8 cell;
        ebool hit;
        ebool[SHIP_COUNT] sunk;
        bool exists;
        bool isBot;
    }

    struct Game {
        address player;
        uint8 status;
        uint8 phase;
        uint64 createdAt;
        uint64 placementAttempts;
        Fleet playerFleet;
        Fleet botFleet;
        PendingShip pendingPlayer;
        PendingShip pendingBot;
        PendingShot pendingShot;
        // Public shot history as 100-bit masks (bit i = cell i). Public by design:
        // a coordinate that was shot, and whether it hit, is public in Battleship.
        uint128 playerFiredMask;
        uint128 botFiredMask;
        uint128 playerHitMask;
        uint128 botHitMask;
        uint8 playerHits;
        uint8 botHits;
        uint8 sunkBot; // bitmask over the 5 bot ships
        uint8 sunkPlayer; // bitmask over the 5 player ships
        bool winnerIsBot;
        bool revealed;
        bool revealRequested;
        bytes32[34] revealHandles;
        uint8[FLEET_CELLS] revealedPlayerCells;
        uint8[FLEET_CELLS] revealedBotCells;
        // Bot target preview (encrypted until publicly decrypted by the caller).
        bool botTargetReady;
        bool botTargeted; // true: single targeted neighbour; false: 4 hunt draws
        euint8 botTarget;
        euint8[4] botHuntTargets;
    }

    uint256 private _nextGameId = 1;
    mapping(uint256 => Game) private _games;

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
            uint128 playerFiredMask,
            uint128 botFiredMask,
            uint128 playerHitMask,
            uint128 botHitMask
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

    /// @notice Pending placement validity handle (for the relayer to decrypt).
    function getPendingValidHandle(uint256 gameId, bool isBot) external view returns (bytes32) {
        Game storage g = _games[gameId];
        PendingShip storage p = isBot ? g.pendingBot : g.pendingPlayer;
        if (!p.exists) revert NoPendingFleet();
        return ebool.unwrap(p.valid);
    }

    /// @notice Pending shot handles: [hit, sunk0..sunk4] (for the relayer to decrypt).
    function getPendingShotHandles(uint256 gameId) external view returns (bytes32[6] memory) {
        Game storage g = _games[gameId];
        if (!g.pendingShot.exists) revert NoPendingShot();
        bytes32[6] memory h;
        h[0] = ebool.unwrap(g.pendingShot.hit);
        for (uint8 i = 0; i < SHIP_COUNT; i++) {
            h[i + 1] = ebool.unwrap(g.pendingShot.sunk[i]);
        }
        return h;
    }

    /// @notice Bot target preview handles (for the relayer to decrypt).
    /// @dev Returns (targeted, targetedHandle, huntHandles). In targeted mode only
    ///      targetedHandle is meaningful; in hunt mode only huntHandles are.
    function getBotTargetHandles(uint256 gameId)
        external
        view
        returns (bool targeted, bytes32 targetedHandle, bytes32[4] memory huntHandles)
    {
        Game storage g = _games[gameId];
        if (!g.botTargetReady) revert NoBotTarget();
        huntHandles[0] = euint8.unwrap(g.botHuntTargets[0]);
        huntHandles[1] = euint8.unwrap(g.botHuntTargets[1]);
        huntHandles[2] = euint8.unwrap(g.botHuntTargets[2]);
        huntHandles[3] = euint8.unwrap(g.botHuntTargets[3]);
        return (g.botTargeted, euint8.unwrap(g.botTarget), huntHandles);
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
    function getRevealHandles(uint256 gameId) external view returns (bytes32[34] memory) {
        Game storage g = _games[gameId];
        if (!g.revealRequested) revert RevealNotAllowed();
        return g.revealHandles;
    }

    // ------------------------------------------------------------------------
    // Game creation + placement
    // ------------------------------------------------------------------------
    function createGame() external returns (uint256 gameId) {
        gameId = _nextGameId++;
        Game storage g = _games[gameId];
        g.player = msg.sender;
        g.status = STATUS_PLACING;
        g.phase = PHASE_PLAYER_TURN;
        g.createdAt = uint64(block.timestamp);
        emit GameCreated(gameId, msg.sender);
    }

    /// @notice Start placement for one side: generate a candidate for its first
    ///         ship. The candidate's validity (one ebool) is made publicly
    ///         decryptable; call resolvePlacement() with the decrypted bit to
    ///         commit the ship or redraw it. Repeat until all 5 ships are placed.
    function deployFleet(uint256 gameId, bool isBot) external {
        Game storage g = _games[gameId];
        if (msg.sender != g.player) revert NotPlayer();
        if (g.status != STATUS_PLACING) revert NotPlacing();
        Fleet storage f = isBot ? g.botFleet : g.playerFleet;
        PendingShip storage p = isBot ? g.pendingBot : g.pendingPlayer;
        if (f.committed || p.exists) revert NoPendingFleet();
        _placeNextShip(g, isBot, gameId);
    }

    /// @notice Resolve a placement candidate with the publicly decrypted validity bit.
    /// @dev Anyone may call this — submitting a KMS-signed public decryption result
    ///      confers no privilege. If the candidate was invalid it is discarded and
    ///      a fresh candidate for the SAME ship is generated in the same call.
    function resolvePlacement(
        uint256 gameId,
        bool isBot,
        bytes32[] memory handles,
        bytes memory abiEncodedCleartexts,
        bytes memory decryptionProof
    ) external {
        Game storage g = _games[gameId];
        if (g.status != STATUS_PLACING) revert NotPlacing();
        PendingShip storage p = isBot ? g.pendingBot : g.pendingPlayer;
        if (!p.exists) revert NoPendingFleet();
        if (handles.length != 1 || handles[0] != ebool.unwrap(p.valid)) revert HandlesMismatch();
        FHE.checkSignatures(handles, abiEncodedCleartexts, decryptionProof);
        (bool valid) = abi.decode(abiEncodedCleartexts, (bool));

        g.placementAttempts += 1;
        if (g.placementAttempts > MAX_PLACEMENT_ATTEMPTS) {
            g.status = STATUS_ABANDONED;
            emit GameAbandoned(gameId);
            revert TooManyPlacementAttempts();
        }

        if (valid) {
            _commitShip(g, isBot, gameId);
        } else {
            // Discard and redraw the same ship immediately.
            _placeNextShip(g, isBot, gameId);
        }

        if (g.playerFleet.committed && g.botFleet.committed) {
            g.status = STATUS_ACTIVE;
            g.phase = PHASE_PLAYER_TURN;
            emit FleetsDeployed(gameId);
        }
    }

    function _commitShip(Game storage g, bool isBot, uint256 gameId) internal {
        PendingShip storage p = isBot ? g.pendingBot : g.pendingPlayer;
        Fleet storage f = isBot ? g.botFleet : g.playerFleet;
        uint8 start = _shipStart(p.shipIndex);
        for (uint8 k = 0; k < p.len; k++) {
            f.cells[start + k] = p.cells[k];
            FHE.allowThis(f.cells[start + k]);
            if (!isBot) {
                // The player may user-decrypt their OWN fleet, and only theirs.
                FHE.allow(f.cells[start + k], g.player);
            }
        }
        p.exists = false;
        f.placedShips += 1;
        emit ShipPlaced(gameId, isBot, p.shipIndex);
        if (f.placedShips == SHIP_COUNT) {
            for (uint8 s = 0; s < SHIP_COUNT; s++) {
                f.hitCounts[s] = FHE.asEuint8(0);
                FHE.allowThis(f.hitCounts[s]);
            }
            f.committed = true;
        } else {
            _placeNextShip(g, isBot, gameId);
        }
    }

    function _placeNextShip(Game storage g, bool isBot, uint256 gameId) internal {
        Fleet storage f = isBot ? g.botFleet : g.playerFleet;
        PendingShip storage p = isBot ? g.pendingBot : g.pendingPlayer;
        (euint8[5] memory cells, uint8 len, ebool valid) = _generateShip(f);
        for (uint8 i = 0; i < 5; i++) {
            p.cells[i] = cells[i];
            FHE.allowThis(p.cells[i]);
        }
        p.len = len;
        p.shipIndex = f.placedShips;
        p.valid = FHE.makePubliclyDecryptable(valid);
        p.exists = true;
        emit FleetCandidate(gameId, isBot, g.placementAttempts);
    }

    /// @notice Generate one uniform random ship, valid by construction except for
    ///         overlap with already-placed ships, which is reduced to a single
    ///         validity ebool.
    /// @dev For a ship of length L: total valid placements = 20*(11-L) (10 rows x
    ///      (11-L) cols horizontal + the same vertical). A 16-bit draw is mapped
    ///      into range with rem(total): this is NOT rejection sampling, it has a
    ///      small documented bias — 65536 = 546*120 + 16, so for L=5 the first 16
    ///      placements get 547/65536 instead of 546/65536 (+0.18%); worst case
    ///      over all lengths is +0.25%. That bias buys roughly half the placement
    ///      transactions vs drawing r in [0,256) and rejecting r >= total
    ///      (valid only 47–70% of the time), which on Sepolia would make Auto
    ///      Deploy take ~10 minutes of sequential tx+decrypt steps. The mapped
    ///      index is then split with plaintext div/rem onto orientation/row/col,
    ///      so ANY mapped value yields a valid straight in-bounds ship.
    ///      Overlap is checked only against the ships already committed for
    ///      this fleet (at most 30 pairwise eq for the last ship). Rejection
    ///      sampling on the overlap bit makes the accepted ship uniform over
    ///      non-overlapping placements. Fixed-length loops throughout:
    ///      every candidate cell is compared against every placed cell.
    function _generateShip(Fleet storage fleet)
        internal
        returns (euint8[5] memory cells, uint8 len, ebool valid)
    {
        uint8 shipIndex = fleet.placedShips;
        len = _shipLength(shipIndex);
        uint8 span = 11 - len; // valid start coordinates per axis: 0..span-1
        uint8 horizCount = 10 * span;
        uint8 total = 20 * span;
        // Uniform-ish index into valid placements (see doc above: bias <=0.25%).
        euint8 r = FHE.asEuint8(FHE.rem(FHE.randEuint16(), uint16(total)));
        valid = FHE.asEbool(true); // r is always in range; only overlap can fail
        ebool isHoriz = FHE.lt(r, horizCount);
        euint8 idx = FHE.select(isHoriz, r, FHE.sub(r, horizCount));
        euint8 row = FHE.select(isHoriz, FHE.div(idx, span), FHE.rem(idx, span));
        euint8 col = FHE.select(isHoriz, FHE.rem(idx, span), FHE.div(idx, span));
        euint8 step = FHE.select(isHoriz, FHE.asEuint8(1), FHE.asEuint8(10));
        euint8 start = FHE.add(FHE.mul(row, uint8(10)), col);
        for (uint8 k = 0; k < len; k++) {
            cells[k] = FHE.add(start, FHE.mul(step, k));
        }
        for (uint8 k = len; k < 5; k++) {
            cells[k] = FHE.asEuint8(0); // padding, never committed
        }
        // Overlap vs already-placed cells of this fleet (fleet.cells[0..start-1]).
        uint8 placedCells = _shipStart(shipIndex);
        ebool overlap = FHE.asEbool(false);
        for (uint8 k = 0; k < len; k++) {
            for (uint8 j = 0; j < placedCells; j++) {
                overlap = FHE.or(overlap, FHE.eq(cells[k], fleet.cells[j]));
            }
        }
        valid = FHE.and(valid, FHE.not(overlap));
    }

    function _shipLength(uint8 ship) internal pure returns (uint8) {
        if (ship == 0) return SHIP0_LEN;
        if (ship == 1) return SHIP1_LEN;
        if (ship == 2) return SHIP2_LEN;
        if (ship == 3) return SHIP3_LEN;
        return SHIP4_LEN;
    }

    function _shipStart(uint8 ship) internal pure returns (uint8) {
        if (ship == 0) return SHIP0_START;
        if (ship == 1) return SHIP1_START;
        if (ship == 2) return SHIP2_START;
        if (ship == 3) return SHIP3_START;
        return SHIP4_START;
    }

    // ------------------------------------------------------------------------
    // Shots
    // ------------------------------------------------------------------------
    /// @notice Fire at a public coordinate. The coordinate is public (everyone
    ///         sees where you shot); whether a ship is there is computed on
    ///         ciphertext. Also prepares the bot's next target preview, so the
    ///         bot move needs no extra randomness call.
    function fire(uint256 gameId, uint8 cell) external {
        Game storage g = _games[gameId];
        if (msg.sender != g.player) revert NotPlayer();
        if (g.status != STATUS_ACTIVE) revert NotActive();
        if (g.phase != PHASE_PLAYER_TURN) revert WrongPhase(PHASE_PLAYER_TURN, g.phase);
        if (cell >= BOARD_CELLS) revert InvalidCell();
        if (_bit(g.playerFiredMask, cell)) revert CellAlreadyFired();

        (ebool hit, ebool[SHIP_COUNT] memory sunk) = _computeShot(g.botFleet, cell);
        g.pendingShot = PendingShot({
            cell: cell,
            hit: FHE.makePubliclyDecryptable(hit),
            sunk: _markSunkPublic(sunk),
            exists: true,
            isBot: false
        });
        g.phase = PHASE_PLAYER_RESOLVING;
        _prepareBotTarget(g, gameId);
        emit ShotFired(gameId, cell, false);
    }

    function _markSunkPublic(ebool[SHIP_COUNT] memory sunk) internal returns (ebool[SHIP_COUNT] memory out) {
        for (uint8 i = 0; i < SHIP_COUNT; i++) {
            out[i] = FHE.makePubliclyDecryptable(sunk[i]);
        }
    }

    /// @notice Resolve the player's shot with the publicly decrypted hit/sunk bits.
    /// @dev Anyone may call this — it only submits a KMS-signed decryption result.
    function resolveShot(
        uint256 gameId,
        bytes32[] memory handles,
        bytes memory abiEncodedCleartexts,
        bytes memory decryptionProof
    ) external {
        Game storage g = _games[gameId];
        if (g.status != STATUS_ACTIVE) revert NotActive();
        if (g.phase != PHASE_PLAYER_RESOLVING) revert WrongPhase(PHASE_PLAYER_RESOLVING, g.phase);
        if (!g.pendingShot.exists || g.pendingShot.isBot) revert NoPendingShot();
        _verifyShotHandles(g, handles);
        FHE.checkSignatures(handles, abiEncodedCleartexts, decryptionProof);
        (bool hit, bool s0, bool s1, bool s2, bool s3, bool s4) = abi.decode(
            abiEncodedCleartexts,
            (bool, bool, bool, bool, bool, bool)
        );
        bool[SHIP_COUNT] memory sunk = [s0, s1, s2, s3, s4];
        _applyShotResult(g, gameId, false, hit, sunk);
    }

    /// @notice Fire the bot's shot at a target chosen from the preview.
    /// @dev `target` must be one of the decrypted preview targets (targeted mode:
    ///      the single target; hunt mode: one of the 4 draws). The proof verifies
    ///      the preview handle(s); the target itself is checked in plaintext.
    function botFire(
        uint256 gameId,
        uint8 target,
        bytes32[] memory handles,
        bytes memory abiEncodedCleartexts,
        bytes memory decryptionProof
    ) external {
        Game storage g = _games[gameId];
        if (g.status != STATUS_ACTIVE) revert NotActive();
        if (g.phase != PHASE_BOT_TURN) revert WrongPhase(PHASE_BOT_TURN, g.phase);
        if (!g.botTargetReady) revert NoBotTarget();
        if (target >= BOARD_CELLS) revert InvalidCell();
        if (_bit(g.botFiredMask, target)) revert CellAlreadyFired();
        _verifyBotTarget(g, target, handles, abiEncodedCleartexts, decryptionProof);

        (ebool hit, ebool[SHIP_COUNT] memory sunk) = _computeShot(g.playerFleet, target);
        g.pendingShot = PendingShot({
            cell: target,
            hit: FHE.makePubliclyDecryptable(hit),
            sunk: _markSunkPublic(sunk),
            exists: true,
            isBot: true
        });
        g.botTargetReady = false;
        g.phase = PHASE_BOT_RESOLVING;
        emit ShotFired(gameId, target, true);
    }

    /// @notice Resolve the bot's shot with the publicly decrypted hit/sunk bits.
    function resolveBotShot(
        uint256 gameId,
        bytes32[] memory handles,
        bytes memory abiEncodedCleartexts,
        bytes memory decryptionProof
    ) external {
        Game storage g = _games[gameId];
        if (g.status != STATUS_ACTIVE) revert NotActive();
        if (g.phase != PHASE_BOT_RESOLVING) revert WrongPhase(PHASE_BOT_RESOLVING, g.phase);
        if (!g.pendingShot.exists || !g.pendingShot.isBot) revert NoPendingShot();
        _verifyShotHandles(g, handles);
        FHE.checkSignatures(handles, abiEncodedCleartexts, decryptionProof);
        (bool hit, bool s0, bool s1, bool s2, bool s3, bool s4) = abi.decode(
            abiEncodedCleartexts,
            (bool, bool, bool, bool, bool, bool)
        );
        bool[SHIP_COUNT] memory sunk = [s0, s1, s2, s3, s4];
        _applyShotResult(g, gameId, true, hit, sunk);
    }

    /// @notice Regenerate the bot target preview (e.g. all hunt draws were already
    ///         fired). Only meaningful on the bot's turn.
    function botPickTarget(uint256 gameId) external {
        Game storage g = _games[gameId];
        if (msg.sender != g.player) revert NotPlayer();
        if (g.status != STATUS_ACTIVE) revert NotActive();
        if (g.phase != PHASE_BOT_TURN) revert WrongPhase(PHASE_BOT_TURN, g.phase);
        _prepareBotTarget(g, gameId);
    }

    /// @notice Compute hit + sunk bits for a shot at `cell` against `fleet`,
    ///         updating that fleet's encrypted per-ship hit counters.
    /// @dev Fixed length, always: all 17 cells are compared, all 5 counters are
    ///      updated with FHE.select every shot, all 5 sunk bits are evaluated.
    ///      No branching on any encrypted value.
    function _computeShot(Fleet storage fleet, uint8 cell)
        internal
        returns (ebool hit, ebool[SHIP_COUNT] memory sunk)
    {
        euint8 shot = FHE.asEuint8(cell);
        hit = FHE.asEbool(false);
        for (uint8 i = 0; i < FLEET_CELLS; i++) {
            hit = FHE.or(hit, FHE.eq(shot, fleet.cells[i]));
        }
        for (uint8 s = 0; s < SHIP_COUNT; s++) {
            uint8 start = _shipStart(s);
            uint8 len = _shipLength(s);
            ebool shipHit = FHE.asEbool(false);
            for (uint8 k = 0; k < len; k++) {
                shipHit = FHE.or(shipHit, FHE.eq(shot, fleet.cells[start + k]));
            }
            fleet.hitCounts[s] = FHE.select(
                shipHit,
                FHE.add(fleet.hitCounts[s], uint8(1)),
                fleet.hitCounts[s]
            );
            FHE.allowThis(fleet.hitCounts[s]);
            sunk[s] = FHE.eq(fleet.hitCounts[s], len);
        }
    }

    function _verifyShotHandles(Game storage g, bytes32[] memory handles) internal view {
        if (handles.length != 6) revert HandlesMismatch();
        if (handles[0] != ebool.unwrap(g.pendingShot.hit)) revert HandlesMismatch();
        for (uint8 i = 0; i < SHIP_COUNT; i++) {
            if (handles[i + 1] != ebool.unwrap(g.pendingShot.sunk[i])) revert HandlesMismatch();
        }
    }

    function _applyShotResult(Game storage g, uint256 gameId, bool isBot, bool hit, bool[SHIP_COUNT] memory sunk) internal {
        uint8 cell = g.pendingShot.cell;
        if (isBot) {
            g.botFiredMask = _setBit(g.botFiredMask, cell);
            if (hit) {
                g.botHitMask = _setBit(g.botHitMask, cell);
                g.botHits += 1;
            }
            for (uint8 s = 0; s < SHIP_COUNT; s++) {
                if (sunk[s] && (g.sunkPlayer & (uint8(1) << s)) == 0) {
                    g.sunkPlayer |= (uint8(1) << s);
                    emit ShipSunk(gameId, s, false);
                }
            }
        } else {
            g.playerFiredMask = _setBit(g.playerFiredMask, cell);
            if (hit) {
                g.playerHitMask = _setBit(g.playerHitMask, cell);
                g.playerHits += 1;
            }
            for (uint8 s = 0; s < SHIP_COUNT; s++) {
                if (sunk[s] && (g.sunkBot & (uint8(1) << s)) == 0) {
                    g.sunkBot |= (uint8(1) << s);
                    emit ShipSunk(gameId, s, true);
                }
            }
        }
        g.pendingShot.exists = false;
        emit ShotResolved(gameId, cell, isBot, hit);

        uint8 sunkMask = isBot ? g.sunkPlayer : g.sunkBot;
        if (sunkMask == 31) {
            g.status = STATUS_FINISHED;
            g.winnerIsBot = isBot;
            emit GameFinished(gameId, isBot);
        } else {
            g.phase = isBot ? PHASE_PLAYER_TURN : PHASE_BOT_TURN;
        }
    }

    function _prepareBotTarget(Game storage g, uint256 gameId) internal {
        // Collect unfired neighbours of bot hit cells (public state).
        uint8[] memory neighbours = new uint8[](100);
        uint256 count = 0;
        bool[] memory seen = new bool[](100);
        for (uint8 cell = 0; cell < BOARD_CELLS; cell++) {
            if (!_bit(g.botHitMask, cell)) continue;
            uint8 row = cell / 10;
            uint8 col = cell % 10;
            // Up / down / left / right, in bounds, unfired, deduped.
            if (row > 0) count = _addNeighbour(neighbours, seen, count, cell - 10, g.botFiredMask);
            if (row < 9) count = _addNeighbour(neighbours, seen, count, cell + 10, g.botFiredMask);
            if (col > 0) count = _addNeighbour(neighbours, seen, count, cell - 1, g.botFiredMask);
            if (col < 9) count = _addNeighbour(neighbours, seen, count, cell + 1, g.botFiredMask);
        }
        if (count > 0) {
            euint16 idx = FHE.rem(FHE.randEuint16(), uint16(count));
            euint8 target = FHE.asEuint8(0);
            for (uint256 k = 0; k < count; k++) {
                target = FHE.select(FHE.eq(idx, uint16(k)), FHE.asEuint8(neighbours[k]), target);
            }
            g.botTarget = FHE.makePubliclyDecryptable(target);
            g.botTargeted = true;
        } else {
            for (uint8 i = 0; i < 4; i++) {
                g.botHuntTargets[i] = FHE.asEuint8(FHE.rem(FHE.randEuint16(), uint16(100)));
                FHE.makePubliclyDecryptable(g.botHuntTargets[i]);
            }
            g.botTargeted = false;
        }
        g.botTargetReady = true;
        emit BotTargetReady(gameId, g.botTargeted);
    }

    function _addNeighbour(uint8[] memory list, bool[] memory seen, uint256 count, uint8 cell, uint128 firedMask)
        internal
        pure
        returns (uint256)
    {
        if (_bit(firedMask, cell) || seen[cell]) return count;
        seen[cell] = true;
        list[count] = cell;
        return count + 1;
    }

    function _verifyBotTarget(
        Game storage g,
        uint8 target,
        bytes32[] memory handles,
        bytes memory abiEncodedCleartexts,
        bytes memory decryptionProof
    ) internal {
        if (g.botTargeted) {
            if (handles.length != 1 || handles[0] != euint8.unwrap(g.botTarget)) revert HandlesMismatch();
            FHE.checkSignatures(handles, abiEncodedCleartexts, decryptionProof);
            (uint8 clearTarget) = abi.decode(abiEncodedCleartexts, (uint8));
            if (clearTarget != target) revert TargetNotInPreview();
        } else {
            if (handles.length != 4) revert HandlesMismatch();
            for (uint8 i = 0; i < 4; i++) {
                if (handles[i] != euint8.unwrap(g.botHuntTargets[i])) revert HandlesMismatch();
            }
            FHE.checkSignatures(handles, abiEncodedCleartexts, decryptionProof);
            (uint8 t0, uint8 t1, uint8 t2, uint8 t3) = abi.decode(
                abiEncodedCleartexts,
                (uint8, uint8, uint8, uint8)
            );
            if (target != t0 && target != t1 && target != t2 && target != t3) revert TargetNotInPreview();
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
    /// @dev Cleartexts are 34 abi-encoded uint8 values (player cells then bot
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
        if (handles.length != 34) revert HandlesMismatch();
        for (uint8 i = 0; i < 34; i++) {
            if (handles[i] != g.revealHandles[i]) revert HandlesMismatch();
        }
        FHE.checkSignatures(handles, abiEncodedCleartexts, decryptionProof);
        if (abiEncodedCleartexts.length != 34 * 32) revert HandlesMismatch();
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
    function abandonGame(uint256 gameId) external {
        Game storage g = _games[gameId];
        if (g.status == STATUS_FINISHED || g.status == STATUS_ABANDONED) revert NotActive();
        if (msg.sender != g.player && block.timestamp < g.createdAt + GAME_EXPIRY) revert NotPlayer();
        g.status = STATUS_ABANDONED;
        emit GameAbandoned(gameId);
    }

    // ------------------------------------------------------------------------
    // Bit helpers (public shot history is stored as 100-bit masks)
    // ------------------------------------------------------------------------
    function _bit(uint128 mask, uint8 cell) internal pure returns (bool) {
        return (mask & (uint128(1) << cell)) != 0;
    }

    function _setBit(uint128 mask, uint8 cell) internal pure returns (uint128) {
        return mask | (uint128(1) << cell);
    }
}
