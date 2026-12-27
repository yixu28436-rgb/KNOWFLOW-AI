import type { ReactNode } from 'react';

export interface PageHeaderProps {
  eyebrow?: string;
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
}

/** Consistent page heading with a single h1 per page and optional actions. */
export function PageHeader({ eyebrow, title, description, actions }: PageHeaderProps) {
  return (
    <header className="kf-page-head">
      <div className="kf-page-head-main">
        {eyebrow ? <div className="kf-eyebrow">{eyebrow}</div> : null}
        <h1 className="kf-page-title">{title}</h1>
        {description ? <p className="kf-page-subtitle">{description}</p> : null}
      </div>
      {actions ? <div className="kf-page-head-actions">{actions}</div> : null}
    </header>
  );
}
