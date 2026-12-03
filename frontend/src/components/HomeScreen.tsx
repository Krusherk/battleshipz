/**
 * HomeScreen — the title screen, like IMG_2276.jpeg ("Battle At Sea").
 *
 * The whole title screen is ONE generated asset (homeScene): the
 * "Battle At Sea" bubble logo, the skull flag, the two galleons,
 * the smoke, the wood frame with gold rope — drawn as a picture,
 * not typed as text. A font can never match the reference logo's
 * hand-drawn, bouncing wooden letters, so the logo lives in the
 * image. Only the buttons are real UI: Start Battle (a real
 * RopeButton) and How to Play.
 *
 * It moves a little: the poster slowly zooms, and the Start button
 * glows. All motion is CSS; nothing here is a video.
 */

import { homeScene } from '../assets/images';
import { RopeButton } from './Panels';

export interface HomeScreenProps {
  onStart: () => void;
  onHelp: () => void;
}

export default function HomeScreen({ onStart, onHelp }: HomeScreenProps) {
  return (
    <section className="home" aria-label="Battle At Sea — home">
      <div className="home-hero">
        <img
          className="home-scene"
          src={homeScene}
          alt="Battle At Sea — two pirate galleons battling under a skull-and-crossbones flag"
          draggable={false}
        />
      </div>
      <div className="home-actions">
        <RopeButton onClick={onStart} ariaLabel="Start battle">
          Start Battle
        </RopeButton>
        <button type="button" className="home-help" onClick={onHelp}>
          How to Play
        </button>
      </div>
      <p className="home-tagline">
        Fleets encrypted on Zama — no one sees your ships until the battle is over.
      </p>
      <p className="home-tagline">
        Stake ZAMA. Win the battle. Nobody can peek at your fleet.
      </p>
    </section>
  );
}
