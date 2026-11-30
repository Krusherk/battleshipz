/**
 * Ship — generated picture assets, TOP VIEW, exactly like IMG_2248.jpeg.
 *
 * The board ships in the reference are TOP VIEW (seen from directly
 * above): pointed bow, planked wooden deck, stern castle with windows,
 * sails seen flat from above. Side-view galleons are NOT used on the
 * board — they are decoration only (help panel).
 *
 * Assets (frontend/public/assets/ships/, cream background removed):
 *   topview-1.png / topview-1-h.png — grey-sailed top-view galleon,
 *     bow up (vertical) / bow right (horizontal, pre-rotated 90 deg)
 *   topview-2.png / topview-2-h.png — second top-view variant
 *   topview-blown.png / topview-blown-h.png — BURNING wreck, top view:
 *     charred deck, broken mast, torn sails, flames + black smoke.
 *     Shown instead of the intact ship when a ship is SUNK (all its
 *     cells hit) — not a grey-out filter.
 *
 * The image is ~4.17:1 (length:beam), the same proportions as the
 * reference ships, so a ship is fitted by its LENGTH: horizontal ships
 * fill the slot width, vertical ships fill the slot height, centred.
 */

export interface ShipProps {
  length: 2 | 3;
  orientation: 'h' | 'v';
  sunk?: boolean;
  variant?: 'grey' | 'red' | 'skull';
  className?: string;
}

const SRC: Record<'grey' | 'red' | 'skull', { v: string; h: string }> = {
  grey: { v: '/assets/ships/topview-2.png', h: '/assets/ships/topview-2-h.png' },
  red: { v: '/assets/ships/topview-2.png', h: '/assets/ships/topview-2-h.png' },
  skull: { v: '/assets/ships/topview-1.png', h: '/assets/ships/topview-1-h.png' },
};

const BLOWN: { v: string; h: string } = {
  v: '/assets/ships/topview-blown.png',
  h: '/assets/ships/topview-blown-h.png',
};

export default function Ship({ length, orientation, sunk = false, variant = 'grey', className }: ShipProps) {
  // Sunk ships show the burning wreck, not the intact ship greyed out.
  const src = sunk ? BLOWN[orientation] : SRC[variant][orientation];
  return (
    <img
      src={src}
      alt={sunk ? 'Sunk pirate ship' : 'Pirate ship'}
      draggable={false}
      className={
        `ship-img ship-img-${orientation}${sunk ? ' is-sunk' : ''}` +
        (className ? ` ${className}` : '')
      }
      data-length={length}
    />
  );
}
