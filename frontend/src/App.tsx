/**
 * App — ONE board, like IMG_2248.jpeg ("Battle At Sea").
 *
 * Layout, top to bottom, exactly like the reference:
 *   header (parchment, home / logo / ?)  ->  ONE 6x6 board, centred,
 *   dominating the screen  ->  ONE parchment bottom panel with the
 *   skull-and-crossbones bottom-left and Auto Deploy / Start (or
 *   Fire Salvo once the battle is on) centred in it.
 *
 * Two fleets, one board: a small wood tab above the board switches
 * between YOUR FLEET and ENEMY SEA. Default is Your Fleet while
 * deploying, Enemy Sea once the battle starts (that is the board you
 * fire at). Score / status live in a thin, quiet wood strip under the
 * board — never a parchment scoreboard, never a second board.
 *
 * All game state and chain logic lives in useGame / useDemoGame.
 */

import { useState } from 'react';
import './styles.css';
import { useGame, useDemoGame, countSunk, sunkMaskFromHits, sunkShipCells, PHASE_PLAYER_TURN } from './lib/game';
import { sleep } from './lib/fhe';
import Header from './components/Header';
import HomeScreen from './components/HomeScreen';
import Board from './components/Board';
import { galleonGrey } from './assets/images';
import { RopeButton, SkullBones, Log } from './components/Panels';

const WIN_HITS = 7;
const TOTAL_SHIPS = 3;
const SALVO_SIZE = 3;

function shortAddress(address: string | null): string {
  if (!address) return '';
  return address.length > 10 ? `${address.slice(0, 6)}…${address.slice(-4)}` : address;
}

function HowToPlay() {
  return (
    <ol className="howto">
      <li>
        <span className="howto-num">1</span>
        <b>Connect your wallet</b> — the battle runs on Sepolia.
      </li>
      <li>
        <span className="howto-num">2</span>
        <b>Auto Deploy</b> your fleet of 3 ships (3, 2 and 2 long) in a single transaction. The contract places them in secret — nobody, not even the bot, sees where they hide. Your own ships stay hidden until you tap Show my ships on the Your Fleet tab.
      </li>
      <li>
        <span className="howto-num">3</span>
        <b>Fire salvos of {SALVO_SIZE}</b> at the Enemy Sea. First to {WIN_HITS} hits wins — then reveal both fleets to prove it was fair.
      </li>
      <li>
        <span className="howto-num">4</span>
        <b>The enemy fleet is hidden</b> — that is the whole point: their ships are encrypted, so your hits show as explosions, not boats. Sink a ship and its burning wreck appears on the Enemy Sea. After your salvo, the bot's shots land on your fleet one by one — then you're back on the Enemy Sea to fire again.
      </li>
      <li>
        <span className="howto-num">5</span>
        <b>Every battle has a stake.</b> Live it is 0.001 ETH — win and you get 0.002 back, lose and it goes to the house pool. In the demo you stake 10 ZAMA instead. That is why the fleets have to stay secret: with money on the line, anyone who could see your ships would always win.
      </li>
    </ol>
  );
}

export default function App() {
  const [demoMode, setDemoMode] = useState(false);
  const live = useGame();
  const demo = useDemoGame();
  const { view, connect, setupGame, autoDeploy, showMyShips, startGame, toggleCell, selected, fireSalvo, reveal, playAgain } = demoMode ? demo : live;
  const [boardTab, setBoardTab] = useState<'mine' | 'enemy'>('mine');
  const [showHelp, setShowHelp] = useState(false);
  // Homepage first: the title screen. Start Battle takes you to the
  // game screen; Home takes you back here.
  const [showHome, setShowHome] = useState(true);
  // Bot replay: after the player's salvo the bot's 3 reply shots are
  // shown landing on the player's fleet one by one ({cells, shown}).
  const [botReplay, setBotReplay] = useState<{ cells: number[]; shown: number } | null>(null);
  // The contract goes ACTIVE as soon as both fleets deploy, but the
  // reference flow is Auto Deploy THEN Start as two separate steps, so
  // the Start step is a local UI step: firing only opens after Start.
  const [started, setStarted] = useState(false);

  const inGame = view.status === 'placing' || view.status === 'active';
  const over = view.status === 'finished' || view.status === 'abandoned';
  const won = view.status === 'finished' && view.winnerIsBot === false;
  const lost = view.status === 'finished' && view.winnerIsBot === true;

  // The tab means what it says, in every state: 'mine' shows your
  // fleet, 'enemy' shows the Enemy Sea — including after the game
  // ends. (The old version inverted the tab when the status was not
  // 'active', so after a win/loss Your Fleet showed the bot's board.)
  const showingEnemy = boardTab === 'enemy';

  async function handleAutoDeploy() {
    // One transaction for setup: create the game AND deploy both fleets.
    // (autoDeploy only runs when a game already exists in PLACING.)
    if (view.gameId == null) await setupGame();
    else await autoDeploy();
    setBoardTab('mine');
  }

  async function handlePlayDemo() {
    // One tap, straight into a battle — the old version only flipped a
    // hidden mode flag and left "Connect Wallet" on screen, so it looked
    // like the tap did nothing. Demo connect + deploy + start all run
    // here, and the player lands on the Enemy Sea ready to fire.
    setShowHelp(false);
    setBotReplay(null);
    setDemoMode(true);
    await demo.connect();
    await demo.newGame();
    await demo.autoDeploy();
    await demo.startGame();
    setStarted(true);
    setBoardTab('enemy');
  }

  async function handleStart() {
    if (view.status === 'idle') {
      await setupGame();
    }
    await startGame();
    setStarted(true);
    setBoardTab('enemy');
  }

  async function handleFireSalvo() {
    let res: { botTargets: number[] } | null;
    try {
      res = await fireSalvo();
    } catch {
      // Failed salvo: stay on the Enemy Sea so the player can retry.
      return;
    }
    if (!res) {
      // Game over on the player's salvo (no bot move) — show the fleet.
      setBoardTab('mine');
      return;
    }
    // Replay the bot's salvo on your fleet, one shot at a time: the
    // incoming cell shows a cannonball, then its hit or miss lands.
    // Afterwards the board returns to the Enemy Sea by itself, ready
    // for the next salvo — the player never has to tap back.
    setBoardTab('mine');
    setBotReplay({ cells: res.botTargets, shown: 0 });
    // v4: snappier replay — 200ms per shot, 400ms hold, then back to
    // the Enemy Sea. Still shot by shot, just faster.
    for (let i = 0; i < res.botTargets.length; i++) {
      await sleep(200);
      setBotReplay((prev) => (prev ? { cells: prev.cells, shown: prev.shown + 1 } : prev));
    }
    await sleep(400);
    setBotReplay(null);
    setBoardTab('enemy');
  }

  function handlePlayAgain() {
    setBotReplay(null);
    setStarted(false);
    setBoardTab('mine');
    playAgain();
  }

  function handleGoHome() {
    // Home always does something visible: close the help panel first,
    // otherwise reset to a fresh game and show the title screen.
    if (showHelp) {
      setShowHelp(false);
      return;
    }
    handlePlayAgain();
    setShowHome(true);
  }

  // Fire Salvo needs exactly 3 picks AND the player's turn. The phase
  // gate is the load-bearing one: it comes from the refreshed onchain
  // public state, not from the local busy flag — busy can be null while
  // the phase is still BOT_TURN/BOT_RESOLVING (page resumed mid-round,
  // bot move failed partway), and firing then reverts onchain. With
  // 1–2 picks the button stays disabled, so a tap never throws
  // "Select exactly 3 cells" and reads as broken.
  const notYourTurn = view.status === 'active' && view.phase !== PHASE_PLAYER_TURN;
  const canFire = view.status === 'active' && !notYourTurn && selected.length === SALVO_SIZE && view.busy == null;
  const round = Math.max(1, Math.ceil(view.playerFired.length / SALVO_SIZE));
  // During the bot replay, hide the shots that have not landed yet and
  // mark the next one with a cannonball, so the player watches the
  // bot's salvo land tile by tile instead of seeing the finished result.
  const replayHidden = botReplay ? botReplay.cells.slice(botReplay.shown) : [];
  const fleetFired = view.botFired.filter((c) => !replayHidden.includes(c));
  const fleetHits = view.botHitsCells.filter((c) => !replayHidden.includes(c));
  const fleetIncoming =
    botReplay && botReplay.shown < botReplay.cells.length ? [botReplay.cells[botReplay.shown]] : undefined;

  const hud = botReplay
    ? 'Bot is firing at your fleet — watch the shots land!'
    : view.busy
    ? view.busy
    : over
      ? won
        ? `Victory — You ${view.playerHits} · Bot ${view.botHits}${view.payout ? ` · You won ${view.payout}` : ''}${view.zamaBalance !== null ? ` · ${view.zamaBalance} ZAMA` : ''}${view.pool ? ` · Pool ${view.pool}` : ''}`
        : lost
          ? `Defeat — You ${view.playerHits} · Bot ${view.botHits}${view.payout ? ` · ${view.payout}` : ''}${view.zamaBalance !== null ? ` · ${view.zamaBalance} ZAMA` : ''}${view.pool ? ` · Pool ${view.pool}` : ''}`
          : 'Battle over'
      : inGame
        ? `You ${view.playerHits} hits · Bot ${view.botHits} hits — Round ${round} · First to ${WIN_HITS} · Enemy sunk ${countSunk(sunkMaskFromHits(view.playerHitsCells))}/${TOTAL_SHIPS} · Yours sunk ${countSunk(sunkMaskFromHits(view.botHitsCells))}/${TOTAL_SHIPS}${view.stake ? ` · Stake ${view.stake}` : ''}${view.pool ? ` · Pool ${view.pool}` : ''}${view.zamaBalance !== null ? ` · ${view.zamaBalance} ZAMA` : ''}`
        : view.myShips.length > 0
          ? 'Fleet deployed — press Start to open fire!'
          : 'Ready to set sail, Captain.';

  // v6: the homepage is NOT the 600px game shell — it gets the wide
  // landscape title-screen layout (bs-home). The game screen keeps
  // the 600px shell untouched.
  return (
    <div className={`bs-app${showHome ? ' bs-home' : ''}`}>
      <div className="bs-frame">
        <div className="bs-inner">
          {/* The header is the same on the title screen and the game
              screen: same parchment banner, same logo, same medallions —
              the homepage looks exactly like the game page. */}
          <Header onHome={handleGoHome} onHelp={() => setShowHelp((v) => !v)} />

          {showHelp ? (
            <section className="parchment start-panel" aria-label="How to play">
              <img
                className="help-hero"
                src={galleonGrey}
                alt="Pirate galleon with grey sails"
                draggable={false}
              />
              <h2 className="start-title">How to Play</h2>
              <HowToPlay />
              <RopeButton size="small" onClick={() => setShowHelp(false)}>
                Back to Battle
              </RopeButton>
            </section>
          ) : showHome ? (
            <HomeScreen onStart={() => setShowHome(false)} onHelp={() => setShowHelp(true)} />
          ) : (
            <>
              {/* ---- the one board ---- */}
              <div className="board-tabs" role="tablist" aria-label="Choose board">
                <button
                  type="button"
                  role="tab"
                  aria-selected={boardTab === 'mine'}
                  className={`board-tab${boardTab === 'mine' ? ' active' : ''}`}
                  onClick={() => setBoardTab('mine')}
                >
                  Your Fleet
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={boardTab === 'enemy'}
                  className={`board-tab${boardTab === 'enemy' ? ' active' : ''}`}
                  onClick={() => setBoardTab('enemy')}
                >
                  Enemy Sea
                </button>
              </div>

              <p className="board-note">
                Enemy ships are hidden — hits burst into flame. Sink one and its burning wreck is revealed.
                After your salvo, watch the bot's shots land on your fleet — then you're back on the Enemy Sea.
              </p>

              <div className="single-board">
                {showingEnemy ? (
                  <Board
                    title="ENEMY SEA"
                    fired={view.playerFired}
                    hits={view.playerHitsCells}
                    selected={selected}
                    onCell={toggleCell}
                    selectable={view.status === 'active' && started && view.busy == null && !notYourTurn}
                    revealShips={view.revealed ? view.revealedBotShips : undefined}
                    sunkShips={view.revealed ? undefined : sunkShipCells(view.playerHitsCells, sunkMaskFromHits(view.playerHitsCells))}
                  />
                ) : (
                  <Board
                    title="YOUR FLEET"
                    fired={fleetFired}
                    hits={fleetHits}
                    ships={view.myShips}
                    selected={fleetIncoming}
                    revealShips={view.revealed ? view.revealedMyShips : undefined}
                  />
                )}
              </div>

              {/* ---- quiet HUD strip: score + status, no big panels ---- */}
              <div className="hud-strip" role="status" aria-live="polite">
                <span className="hud-text">{hud}</span>
                {view.busy != null && (
                  <div className="hud-track">
                    <div className="hud-fill" style={{ width: `${Math.max(view.progress, 6)}%` }} />
                  </div>
                )}
              </div>

              {/* ---- captain's log: the bot's moves, in plain words ---- */}
              {view.log.length > 0 && <Log entries={view.log} />}

              {/* ---- the one bottom panel, like the reference ---- */}
              <section className="parchment bottom-panel">
                <SkullBones className="bottom-skull" />
                {over ? (
                  <div className="start-actions">
                    <h2 className="result-title">
                      {won ? 'Victory!' : lost ? 'Defeat!' : 'Battle Over'}
                    </h2>
                    {view.payout && (
                      <p className="deploy-note">
                        {won ? `You won ${view.payout}.` : view.payout}
                      </p>
                    )}
                    {view.status === 'finished' && !view.revealed && (
                      <RopeButton onClick={() => void reveal()} disabled={view.busy != null}>
                        Reveal Boards
                      </RopeButton>
                    )}
                    <RopeButton size="small" onClick={handlePlayAgain}>
                      Play Again
                    </RopeButton>
                    <p className="deploy-note">Switch tabs above to see both revealed fleets.</p>
                  </div>
                ) : view.status === 'active' && started ? (
                  <div className="start-actions">
                    <RopeButton onClick={() => void handleFireSalvo()} disabled={!canFire}>
                      Fire Salvo!
                    </RopeButton>
                    <p className="deploy-note">
                      Salvo: {selected.length}/{SALVO_SIZE} shots picked
                      {view.busy != null
                        ? ' — hold fast, the guns are busy…'
                        : notYourTurn
                          ? ' — the bot is firing, hold fast…'
                          : ''}
                    </p>
                  </div>
                ) : (
                  <div className="start-actions">
                    {view.connected ? (
                      <>
                        <RopeButton onClick={() => void handleAutoDeploy()} disabled={view.busy != null}>
                          Auto Deploy
                        </RopeButton>
                        <RopeButton size="small" onClick={() => void handleStart()} disabled={view.busy != null}>
                          Start
                        </RopeButton>
                        <p className="deploy-note">
                          {view.myShips.length === 0
                            ? 'Auto Deploy places your fleet in secret — then press Start.'
                            : 'Fleet deployed. Press Start to open fire!'}
                        </p>
                      </>
                    ) : (
                      <>
                        <RopeButton onClick={() => void connect()} disabled={view.busy != null}>
                          Connect Wallet
                        </RopeButton>
                        <p className="deploy-note">Connect your wallet to ready your fleet.</p>
                      </>
                    )}
                    <RopeButton size="small" onClick={() => void handlePlayDemo()}>
                      Play Demo — no wallet
                    </RopeButton>
                    {demoMode && <p className="deploy-note">Demo mode — local fleets, no wallet, no Sepolia.</p>}
                    {view.connected && (
                      <span className="wallet-chip">
                        <span className="wallet-dot" aria-hidden="true" />
                        Connected&nbsp;<code>{shortAddress(view.address)}</code>
                      </span>
                    )}
                  </div>
                )}
              </section>

              {/* Show my ships: on the Your Fleet tab, while the game is
                  active and the player's ships are not shown yet. One tap
                  = one signature popup (user-decrypt); never automatic. */}
              {view.status === 'active' && boardTab === 'mine' && view.myShips.length === 0 && (
                <section className="parchment bottom-panel">
                  <SkullBones className="bottom-skull" />
                  <div className="start-actions">
                    <RopeButton size="small" onClick={() => void showMyShips()} disabled={view.busy != null}>
                      Show my ships
                    </RopeButton>
                    <p className="deploy-note">Your ships are hidden — tap to reveal them (one signature).</p>
                  </div>
                </section>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
