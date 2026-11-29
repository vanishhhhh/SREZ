import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';

// Sensitive account pages share a self-contained frame without external media.
export function AuthFrame({ children }: { children: ReactNode }) {
  return (
    <main id="main" className="verification-page" tabIndex={-1}>
      <Link to="/" className="wordmark" aria-label="SREZ — на главную">
        SREZ<span>®</span>
      </Link>
      <section className="verification-card">{children}</section>
    </main>
  );
}
