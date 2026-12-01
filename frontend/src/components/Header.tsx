/**
 * Header — the GENERATED background's parchment header, used as-is:
 * parchment + "Battle At Sea" bubble logo + skull flag.
 *
 * Home / "?" are REAL picture buttons now: the corner medallions are
 * cut out of the generated header art (homeBtn / helpBtn, transparent
 * outside the quarter-circle arc) and rendered as <img> inside real
 * <button> elements, positioned exactly over the baked corners. They
 * draw the icon themselves, press in when tapped, and are 20% of the
 * header wide — a proper touch target. The old version was a
 * transparent hotspot over the baked icon: technically clickable, but
 * invisible, with no press feedback, and Home did nothing on the
 * landing screen — it read as a fake button.
 */

import { headerImg, homeBtn, helpBtn } from '../assets/images';

export interface HeaderProps {
  onHome?: () => void;
  onHelp?: () => void;
}

export default function Header({ onHome, onHelp }: HeaderProps) {
  return (
    <header className="bs-header-gen">
      <img
        className="bs-header-img"
        src={headerImg}
        alt="Battle At Sea"
        draggable={false}
      />
      <button type="button" className="bs-header-hotspot bs-header-home" onClick={onHome} aria-label="Home">
        <img className="bs-header-btn-img" src={homeBtn} alt="" draggable={false} />
      </button>
      <button type="button" className="bs-header-hotspot bs-header-help" onClick={onHelp} aria-label="How to play">
        <img className="bs-header-btn-img" src={helpBtn} alt="" draggable={false} />
      </button>
    </header>
  );
}
