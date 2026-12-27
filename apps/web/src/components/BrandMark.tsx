import { useId } from 'react';

export interface BrandMarkProps {
  /** Rendered edge length in px. */
  size?: number;
  className?: string;
  /** When supplied, the mark is exposed as an image with this accessible label. */
  title?: string;
}

/**
 * The KnowFlow mark: an open "K" flow on a deep jade tile with an amber
 * knowledge spark. Drawn inline so it works offline and needs no image request.
 */
export function BrandMark({ size = 36, className, title }: BrandMarkProps) {
  const rawId = useId();
  const uid = `kf-brand-${rawId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const gradientId = `${uid}-bg`;
  const glowId = `${uid}-glow`;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 512 512"
      className={className}
      role={title ? 'img' : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      focusable="false"
    >
      <defs>
        <linearGradient id={gradientId} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#17a087" />
          <stop offset="0.55" stopColor="#0d7a66" />
          <stop offset="1" stopColor="#06483f" />
        </linearGradient>
        <radialGradient id={glowId} cx="0.18" cy="0.1" r="0.8">
          <stop offset="0" stopColor="#ffffff" stopOpacity="0.18" />
          <stop offset="1" stopColor="#ffffff" stopOpacity="0" />
        </radialGradient>
      </defs>
      <rect width="512" height="512" rx="116" fill={`url(#${gradientId})`} />
      <rect width="512" height="512" rx="116" fill={`url(#${glowId})`} />
      <circle cx="112" cy="66" r="170" fill="#ffffff" opacity="0.07" />
      <path d="M164 132v248" stroke="#ffffff" strokeWidth="40" strokeLinecap="round" />
      <path
        d="M356 140 180 256l176 116"
        stroke="#ffffff"
        strokeWidth="40"
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      />
      <circle cx="392" cy="136" r="27" fill="#F2B24A" />
    </svg>
  );
}

export interface BrandLockupProps {
  markSize?: number;
  /** Renders the small uppercase tagline under the name. */
  tagline?: boolean;
  className?: string;
}

export function BrandLockup({ markSize = 36, tagline = true, className }: BrandLockupProps) {
  return (
    <span className={`kf-brand-lockup ${className ?? ''}`}>
      <BrandMark size={markSize} />
      <span className="kf-brand-lockup-text">
        <span className="kf-brand-lockup-name">KnowFlow AI</span>
        {tagline ? <span className="kf-brand-lockup-tag">个人知识中枢</span> : null}
      </span>
    </span>
  );
}
