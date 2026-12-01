/**
 * Board — 6x6 turquoise sea board with wood axis labels (A–F / 1–6),
 * hit / miss markers, selectable salvo cells, and a pirate-ship overlay.
 *
 * Cell indices are 0..35, row-major: cell = row * 6 + col.
 *
 * Props (as specified by the useGame contract):
 *   title        ribbon title, e.g. "YOUR FLEET" / "ENEMY SEA"
 *   fired        cells that have been shot at on this board
 *   hits         subset of `fired` that were hits
 *   ships?       own-fleet cells to draw galleons over (own board)
 *   selected?    currently picked salvo cells (gold outline + cannonball)
 *   onCell?      fired when a cell is clicked
 *   selectable?  whether cells accept clicks
 *   revealShips? ships to draw once boards are revealed (enemy board)
 *   sunkShips?   cells of ships already SUNK (all their cells hit) —
 *                drawn as burning wrecks immediately, long before the
 *                end-of-game reveal. On the enemy board the player only
 *                ever sees a wreck for a ship they sank; the rest of
 *                the fleet stays hidden.
 *
 * Ships are grouped from flat cell lists into contiguous horizontal or
 * vertical runs of 2–3 cells; each run renders one <Ship> spanning it.
 * A run is sunk when every one of its cells is in `hits`.
 */

import Ship from './Ship';

export interface BoardProps {
  title: string;
  fired: number[];
  hits: number[];
  ships?: number[];
  selected?: number[];
  onCell?: (c: number) => void;
  selectable?: boolean;
  revealShips?: number[];
  sunkShips?: number[];
}

const SIZE = 6;
const COLS = ['A', 'B', 'C', 'D', 'E', 'F'];

interface ShipGroup {
  cells: number[];
  orientation: 'h' | 'v';
  length: 2 | 3;
}

function groupShipCells(cells: number[]): ShipGroup[] {
  const set = new Set(cells);
  const used = new Set<number>();
  const groups: ShipGroup[] = [];

  for (const c of [...cells].sort((a, b) => a - b)) {
    if (used.has(c) || !set.has(c)) continue;
    const col = c % SIZE;

    // Horizontal run: same row, consecutive columns.
    let run = [c];
    let n = c + 1;
    while (n < c + (SIZE - col) && set.has(n) && !used.has(n)) {
      run.push(n);
      n += 1;
    }
    if (run.length >= 2) {
      run.forEach((x) => used.add(x));
      groups.push({ cells: run, orientation: 'h', length: Math.min(3, run.length) as 2 | 3 });
      continue;
    }

    // Vertical run: same column, consecutive rows.
    run = [c];
    n = c + SIZE;
    while (Math.floor(n / SIZE) < SIZE && set.has(n) && !used.has(n)) {
      run.push(n);
      n += SIZE;
    }
    if (run.length >= 2) {
      run.forEach((x) => used.add(x));
      groups.push({ cells: run, orientation: 'v', length: Math.min(3, run.length) as 2 | 3 });
      continue;
    }

    // A lone cell should never happen (ships are length 2–3 and placed in
    // separate zones). Render a length-2 galleon anchored on it so the
    // fleet is never silently invisible.
    used.add(c);
    groups.push({ cells: [c], orientation: 'h', length: 2 });
  }
  return groups;
}

export default function Board({ title, fired, hits, ships, selected, onCell, selectable, revealShips, sunkShips }: BoardProps) {
  const firedSet = new Set(fired);
  const hitSet = new Set(hits);
  const selectedSet = new Set(selected ?? []);

  // `revealShips` wins when present (revealed enemy fleet); otherwise the
  // fleet passed in `ships` (own fleet).
  const shownShips = revealShips ?? ships;
  const groups = shownShips ? groupShipCells(shownShips) : [];
  // Sunk ships are drawn as burning wrecks on top of their hit cells.
  // (On the own board they are already in `groups` with sunk=true; on
  // the enemy board they arrive separately via `sunkShips`.)
  const sunkGroups = sunkShips ? groupShipCells(sunkShips) : [];

  const slotStyle = (g: ShipGroup) => {
    const start = g.cells[0];
    const row = Math.floor(start / SIZE);
    const col = start % SIZE;
    return g.orientation === 'h'
      ? {
          left: `${(col * 100) / SIZE}%`,
          top: `${(row * 100) / SIZE}%`,
          width: `${(g.length * 100) / SIZE}%`,
          height: `${100 / SIZE}%`,
        }
      : {
          left: `${(col * 100) / SIZE}%`,
          top: `${(row * 100) / SIZE}%`,
          width: `${100 / SIZE}%`,
          height: `${(g.length * 100) / SIZE}%`,
        };
  };

  // Sail variants: the 3-cell galleon flies the red sail, the 2-cell
  // galleons alternate skull / grey — like the reference painting.
  let twoCellSeen = 0;
  const variantFor = (g: ShipGroup): 'grey' | 'red' | 'skull' => {
    if (g.length === 3) return 'red';
    twoCellSeen += 1;
    return twoCellSeen === 1 ? 'skull' : 'grey';
  };

  const cellLabel = (c: number) => `${COLS[c % SIZE]}${Math.floor(c / SIZE) + 1}`;

  return (
    <div className="board-shell">
      <div className="board-title">{title}</div>
      <div className="board-frame">
        <div className="axis-row" aria-hidden="true">
          {COLS.map((l) => (
            <span key={l} className="axis-label">{l}</span>
          ))}
        </div>
        <div className="board-middle">
          <div className="axis-col" aria-hidden="true">
            {Array.from({ length: SIZE }, (_, i) => (
              <span key={i} className="axis-label">{i + 1}</span>
            ))}
          </div>

          <div className="sea-grid" role="grid" aria-label={title}>
            {Array.from({ length: SIZE * SIZE }, (_, c) => {
              const isHit = hitSet.has(c);
              const isFired = firedSet.has(c);
              const isSelected = selectedSet.has(c);
              const classes = ['sea-cell'];
              if (selectable) classes.push('selectable');
              if (isSelected) classes.push('is-selected');
              return (
                <button
                  key={c}
                  type="button"
                  role="gridcell"
                  aria-label={`${cellLabel(c)}${isHit ? ', hit' : isFired ? ', miss' : isSelected ? ', selected' : ''}`}
                  className={classes.join(' ')}
                  disabled={!selectable}
                  onClick={() => onCell?.(c)}
                >
                  {isHit && (
                    <>
                      <span className="hit-burst" aria-hidden="true" />
                      <span className="hit-smoke" aria-hidden="true" />
                    </>
                  )}
                  {!isHit && isFired && <span className="miss-dot" aria-hidden="true" />}
                  {!isFired && isSelected && <span className="sel-ball" aria-hidden="true" />}
                </button>
              );
            })}

            {(groups.length > 0 || sunkGroups.length > 0) && (
              <div className="ship-layer" aria-hidden="true">
                {groups.map((g, i) => {
                  const start = g.cells[0];
                  const sunk = g.cells.every((x) => hitSet.has(x));
                  return (
                    <div key={`${start}-${i}`} className={`ship-slot${sunk ? ' is-sunk' : ''}`} style={slotStyle(g)}>
                      {sunk && <span className="sunk-smoke" />}
                      <Ship length={g.length} orientation={g.orientation} sunk={sunk} variant={variantFor(g)} />
                    </div>
                  );
                })}
                {sunkGroups.map((g, i) => (
                  <div key={`sunk-${g.cells[0]}-${i}`} className="ship-slot is-sunk" style={slotStyle(g)}>
                    <span className="sunk-smoke" />
                    <Ship length={g.length} orientation={g.orientation} sunk variant="skull" />
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="axis-col" aria-hidden="true">
            {Array.from({ length: SIZE }, (_, i) => (
              <span key={i} className="axis-label">{i + 1}</span>
            ))}
          </div>
        </div>
        <div className="axis-row" aria-hidden="true">
          {COLS.map((l) => (
            <span key={l} className="axis-label">{l}</span>
          ))}
        </div>
      </div>
    </div>
  );
}
