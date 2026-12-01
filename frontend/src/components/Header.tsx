/**
 * Header — the GENERATED background's parchment header, used as-is:
 * parchment + "Battle At Sea" bubble logo + skull flag + home / "?"
 * corners, exactly like IMG_2248.jpeg.
 *
 * The home and "?" icons are baked into the image, so the buttons are
 * transparent overlays positioned over the baked corners (they do not
 * draw anything themselves).
 */

import { headerImg } from '../assets/images';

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
        <span className="sr-only">Home</span>
      </button>
      <button type="button" className="bs-header-hotspot bs-header-help" onClick={onHelp} aria-label="How to play">
        <span className="sr-only">How to play</span>
      </button>
    </header>
  );
}
