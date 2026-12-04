/**
 * HomeScreen — the title screen, built from the SAME pieces as the
 * game page (IMG_2379.jpeg): the generated parchment header with the
 * "Battle At Sea" bubble logo + skull flag (rendered by Header in
 * App.tsx, shared with the game screen so the two cannot drift
 * apart), and below it a parchment panel exactly like the game's
 * bottom panel — skull, Start Battle, How to Play, and the stake
 * line. No separate poster, no typed title: the logo lives in the
 * header image, and the buttons are real UI.
 *
 * It moves a little: the Start button glows. All motion is CSS;
 * nothing here is a video.
 */

import { RopeButton, SkullBones } from './Panels';

export interface HomeScreenProps {
  onStart: () => void;
  onHelp: () => void;
}

export default function HomeScreen({ onStart, onHelp }: HomeScreenProps) {
  return (
    <section className="parchment bottom-panel home-panel" aria-label="Battle At Sea — home">
      <SkullBones className="bottom-skull" />
      <div className="home-actions">
        <RopeButton onClick={onStart} ariaLabel="Start battle">
          Start Battle
        </RopeButton>
        <button type="button" className="home-help" onClick={onHelp}>
          How to Play
        </button>
        <p className="home-tagline">
          Fleets encrypted on Zama — no one sees your ships until the battle is over.
        </p>
        <p className="home-tagline">
          Stake ZAMA. Win the battle. Nobody can peek at your fleet.
        </p>
      </div>
    </section>
  );
}
