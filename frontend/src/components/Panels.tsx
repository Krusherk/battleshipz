/**
 * Panels — shared parchment-panel pieces:
 *   RopeButton — wood/parchment button with a rope border, pressed state.
 *   StatusBar  — parchment banner with cannon icon, current step text and
 *                an animated progress bar (never a dead screen).
 *   Log        — scrolling battle log on parchment.
 *   SkullBones — small skull-and-crossbones SVG for the bottom panel.
 */

import { useEffect, useRef, type ReactNode } from 'react';

/* ------------------------------------------------------------------ */

export interface RopeButtonProps {
  children: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  size?: 'large' | 'small';
  type?: 'button' | 'submit';
  ariaLabel?: string;
}

export function RopeButton({ children, onClick, disabled, size = 'large', type = 'button', ariaLabel }: RopeButtonProps) {
  return (
    <button
      type={type}
      className={`rope-btn rope-btn-${size}`}
      onClick={onClick}
      disabled={disabled}
      aria-label={ariaLabel}
    >
      {children}
    </button>
  );
}

/* ------------------------------------------------------------------ */

function CannonIcon({ busy }: { busy: boolean }) {
  return (
    <svg className={`status-cannon${busy ? ' busy' : ''}`} viewBox="0 0 48 32" aria-hidden="true">
      {/* barrel */}
      <g transform="rotate(-18 24 14)">
        <rect x="10" y="9" width="30" height="9" rx="4.5" fill="#2a2a2a" stroke="#111" strokeWidth="1" />
        <circle cx="40" cy="13.5" r="4.6" fill="#1a1a1a" stroke="#000" strokeWidth="1" />
        <circle cx="40" cy="13.5" r="2" fill="#000" />
        <rect x="8" y="10.5" width="5" height="6" rx="2" fill="#3a2312" />
      </g>
      {/* carriage */}
      <path d="M8 20 L26 20 L22 28 L10 28 Z" fill="#6b4423" stroke="#2a180a" strokeWidth="1.2" />
      {/* wheels */}
      <circle cx="14" cy="26" r="5" fill="#4a2f16" stroke="#1c0f05" strokeWidth="1.4" />
      <circle cx="14" cy="26" r="1.8" fill="#d9a441" />
      <circle cx="24" cy="26" r="5" fill="#4a2f16" stroke="#1c0f05" strokeWidth="1.4" />
      <circle cx="24" cy="26" r="1.8" fill="#d9a441" />
      {/* fuse spark */}
      {busy && (
        <g>
          <circle cx="44" cy="4" r="2.4" fill="#ffd23e" />
          <path d="M44 0 L45.5 2.5 M47.5 3 L45 4.5" stroke="#ff7a1a" strokeWidth="1.2" strokeLinecap="round" />
        </g>
      )}
    </svg>
  );
}

export interface StatusBarProps {
  /** Current step, e.g. "Decrypting hit/miss...". Null = idle text. */
  busy: string | null;
  /** 0..100 */
  progress: number;
  /** Text shown when `busy` is null. */
  fallback?: string;
}

export function StatusBar({ busy, progress, fallback = 'Your move, Captain.' }: StatusBarProps) {
  const pct = Math.max(0, Math.min(100, Math.round(progress)));
  return (
    <div className="status-bar parchment" role="status" aria-live="polite">
      <CannonIcon busy={busy !== null} />
      <div className="status-text">
        <div className="status-label">{busy ?? fallback}</div>
        <div className="status-track">
          <div className={`status-fill${busy !== null ? ' animated' : ''}`} style={{ width: `${busy !== null ? Math.max(pct, 6) : pct}%` }} />
        </div>
      </div>
      <div className="status-pct">{busy !== null ? `${pct}%` : ''}</div>
    </div>
  );
}

/* ------------------------------------------------------------------ */

export interface LogProps {
  entries: string[];
}

export function Log({ entries }: LogProps) {
  const boxRef = useRef<HTMLDivElement>(null);

  // Keep the newest entry in view.
  useEffect(() => {
    const el = boxRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [entries.length]);

  return (
    <div className="log-box parchment">
      <h2 className="log-title">Captain&rsquo;s Log</h2>
      {entries.length === 0 ? (
        <p className="log-empty">No entries yet — the sea is quiet&hellip; for now.</p>
      ) : (
        <div ref={boxRef} style={{ maxHeight: 92, overflowY: 'auto' }}>
          {entries.map((line, i) => (
            <p key={i} className="log-line">{line}</p>
          ))}
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */

export function SkullBones({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 48 48" aria-hidden="true">
      <g stroke="#3a2312" strokeWidth="3.4" strokeLinecap="round">
        <line x1="8" y1="36" x2="40" y2="14" />
        <line x1="40" y1="36" x2="8" y2="14" />
      </g>
      <g fill="#3a2312">
        <circle cx="8" cy="36" r="3.4" />
        <circle cx="40" cy="14" r="3.4" />
        <circle cx="40" cy="36" r="3.4" />
        <circle cx="8" cy="14" r="3.4" />
      </g>
      <circle cx="24" cy="21" r="11" fill="#e8d5a8" stroke="#3a2312" strokeWidth="2" />
      <circle cx="20" cy="19" r="2.4" fill="#3a2312" />
      <circle cx="28" cy="19" r="2.4" fill="#3a2312" />
      <path d="M24 21.5 L22.4 25 L25.6 25 Z" fill="#3a2312" />
      <path d="M18.5 27.5 L29.5 27.5 L28.4 32 L19.6 32 Z" fill="#e8d5a8" stroke="#3a2312" strokeWidth="1.6" />
      <path d="M21.5 28 L21.5 31.5 M24 28 L24 31.5 M26.5 28 L26.5 31.5" stroke="#3a2312" strokeWidth="1" />
    </svg>
  );
}
