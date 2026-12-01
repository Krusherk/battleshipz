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
import { useGame, useDemoGame, countSunk, sunkShipCells } from './lib/game';
import Header from './components/Header';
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
        <b>Auto Deploy</b> your fleet of 3 ships (3, 2 and 2 long). The contract places them in secret — nobody, not even the bot, sees where they hide.
      </li>
      <li>
        <span className="howto-num">3</span>
        <b>Fire salvos of {SALVO_SIZE}</b> at the Enemy Sea. First to {WIN_HITS} hits wins — then reveal both fleets to prove it was fair.
      </li>
      <li>
        <span className="howto-num">4</span>
        <b>The enemy fleet is hidden</b> — that is the whole point: their ships are encrypted, so your hits show as explosions, not boats. Sink a ship and its burning wreck appears on the Enemy Sea. The bot fires back after every salvo — check Your Fleet to see the damage.
      </li>
    </ol>
  );
}

export default function App() {
  const [demoMode, setDemoMode] = useState(false);
  const live = useGame();
  const demo = useDemoGame();
  const { view, connect, newGame, autoDeploy, startGame, toggleCell, selected, fireSalvo, reveal, playAgain } = demoMode ? demo : live;
  const [boardTab, setBoardTab] = useState<'mine' | 'enemy'>('mine');
  const [showHelp, setShowHelp] = useState(false);
  // The contract goes ACTIVE as soon as both fleets deploy, but the
  // reference flow is Auto Deploy THEN Start as two separate steps, so
  // the Start step is a local UI step: firing only opens after Start.
  const [started, setStarted] = useState(false);

  const inGame = view.status === 'placing' || view.status === 'active';
  const over = view.status === 'finished' || view.status === 'abandoned';
  const won = view.status === 'finished' && view.winnerIsBot === false;
  const lost = view.status === 'finished' && view.winnerIsBot === true;

  // Show the enemy board once the battle is on (that is where you fire);
  // your own fleet while deploying, so you can see the ships land.
  const showingEnemy = view.status === 'active' ? boardTab === 'enemy' : boardTab === 'mine';

  async function handleAutoDeploy() {
    if (view.gameId == null) await newGame();
    await autoDeploy();
    setBoardTab('mine');
  }

  async function handlePlayDemo() {
    // One tap, straight into a battle — the old version only flipped a
    // hidden mode flag and left "Connect Wallet" on screen, so it looked
    // like the tap did nothing. Demo connect + deploy + start all run
    // here, and the player lands on the Enemy Sea ready to fire.
    setShowHelp(false);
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
      await newGame();
      await autoDeploy();
    }
    await startGame();
    setStarted(true);
    setBoardTab('enemy');
  }

  async function handleFireSalvo() {
    try {
      await fireSalvo();
    } catch {
      // Failed salvo: stay on the Enemy Sea so the player can retry.
      return;
    }
    // The bot has just fired back — show the damage on your own fleet
    // instead of making the player tap over to check it. They tap
    // Enemy Sea again when they are ready to fire the next salvo.
    setBoardTab('mine');
  }

  function handlePlayAgain() {
    setStarted(false);
    setBoardTab('mine');
    playAgain();
  }

  // Fire Salvo needs exactly 3 picks: enabled with 1–2 used to throw
  // "Select exactly 3 cells" on tap, which read as a broken button.
  const canFire = view.status === 'active' && selected.length === SALVO_SIZE && view.busy == null;
  const round = Math.max(1, Math.ceil(view.playerFired.length / SALVO_SIZE));
  const hud = view.busy
    ? view.busy
    : over
      ? won
        ? `Victory — You ${view.playerHits} · Bot ${view.botHits}`
        : lost
          ? `Defeat — You ${view.playerHits} · Bot ${view.botHits}`
          : 'Battle over'
      : inGame
        ? `You ${view.playerHits} hits · Bot ${view.botHits} hits — Round ${round} · First to ${WIN_HITS} · Enemy sunk ${countSunk(view.sunkBot)}/${TOTAL_SHIPS} · Yours sunk ${countSunk(view.sunkPlayer)}/${TOTAL_SHIPS}`
        : view.myShips.length > 0
          ? 'Fleet deployed — press Start to open fire!'
          : 'Ready to set sail, Captain.';

  return (
    <div className="bs-app">
      <div className="bs-frame">
        <div className="bs-inner">
          <Header
            onHome={() => {
              // Home always does something visible: close the help panel
              // first, otherwise reset to a fresh game. The old version
              // did nothing at all on the landing screen, so the button
              // read as fake.
              if (showHelp) setShowHelp(false);
              else if (view.status !== 'idle') handlePlayAgain();
            }}
            onHelp={() => setShowHelp((v) => !v)}
          />

          {showHelp && (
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
          )}

          {!showHelp && (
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
                The bot fires back after every salvo — check Your Fleet for damage.
              </p>

              <div className="single-board">
                {showingEnemy ? (
                  <Board
                    title="ENEMY SEA"
                    fired={view.playerFired}
                    hits={view.playerHitsCells}
                    selected={selected}
                    onCell={toggleCell}
                    selectable={view.status === 'active' && started && view.busy == null}
                    revealShips={view.revealed ? view.revealedBotShips : undefined}
                    sunkShips={view.revealed ? undefined : sunkShipCells(view.playerHitsCells, view.sunkBot)}
                  />
                ) : (
                  <Board
                    title="YOUR FLEET"
                    fired={view.botFired}
                    hits={view.botHitsCells}
                    ships={view.myShips}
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
                      {view.busy != null ? ' — hold fast, the guns are busy…' : ''}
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
            </>
          )}
        </div>
      </div>
    </div>
  );
}
