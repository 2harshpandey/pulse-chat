import React from 'react';
import styled from 'styled-components';

// Toggle to false (or remove from App.tsx) once migration notice is no longer needed.
export const SHOW_MIGRATION_BANNER = true;
const DISMISS_KEY = 'pulse_domain_migration_dismissed_getpulsechat_v1';
const BANNER_ROUTES = new Set(['/', '/index.html', '/room', '/room/', '/about-developer', '/about-developer/']);

const BannerBar = styled.div`
  position: relative;
  z-index: 60;
  width: 100%;
  box-sizing: border-box;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 0.75rem;
  padding: 0.55rem 2.75rem 0.55rem 1rem;
  background: linear-gradient(90deg, rgba(37, 99, 235, 0.94), rgba(79, 70, 229, 0.94));
  color: #f8fafc;
  font-size: 0.82rem;
  line-height: 1.4;
  text-align: center;
  border-bottom: 1px solid rgba(255, 255, 255, 0.18);
  backdrop-filter: blur(8px);

  @media (max-width: 640px) {
    font-size: 0.76rem;
    padding: 0.5rem 2.4rem 0.5rem 0.75rem;
    text-align: left;
  }
`;

const BannerStrong = styled.strong`
  font-weight: 700;
  color: #ffffff;
  white-space: nowrap;
`;

const CloseButton = styled.button`
  position: absolute;
  right: 0.55rem;
  top: 50%;
  transform: translateY(-50%);
  width: 26px;
  height: 26px;
  border-radius: 50%;
  border: 1px solid rgba(255, 255, 255, 0.25);
  background: rgba(15, 23, 42, 0.22);
  color: #ffffff;
  font-size: 1rem;
  line-height: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  padding: 0;
  transition: background 0.15s ease;

  &:hover {
    background: rgba(15, 23, 42, 0.42);
  }
`;

interface DomainMigrationBannerProps {
  pathname: string;
}

export function DomainMigrationBanner({ pathname }: DomainMigrationBannerProps) {
  const [visible, setVisible] = React.useState(false);
  const bannerRef = React.useRef<HTMLDivElement | null>(null);

  React.useEffect(() => {
    if (!SHOW_MIGRATION_BANNER || !BANNER_ROUTES.has(pathname)) {
      setVisible(false);
      return;
    }
    try {
      const dismissed = window.localStorage.getItem(DISMISS_KEY) === '1';
      setVisible(!dismissed);
    } catch {
      setVisible(true);
    }
  }, [pathname]);

  React.useLayoutEffect(() => {
    const root = document.documentElement;
    if (!visible || !bannerRef.current) {
      root.style.setProperty('--migration-banner-height', '0px');
      return;
    }

    const updateHeight = () => {
      const el = bannerRef.current;
      if (!el) return;
      const height = Math.ceil(el.getBoundingClientRect().height);
      root.style.setProperty('--migration-banner-height', `${height}px`);
    };

    updateHeight();

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(updateHeight);
      ro.observe(bannerRef.current);
    }
    window.addEventListener('resize', updateHeight);

    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', updateHeight);
      root.style.setProperty('--migration-banner-height', '0px');
    };
  }, [visible]);

  if (!visible) return null;

  const handleDismiss = () => {
    setVisible(false);
    try {
      window.localStorage.setItem(DISMISS_KEY, '1');
    } catch {
      // ignore storage errors in restricted contexts
    }
  };

  return (
    <BannerBar ref={bannerRef} role="status" aria-live="polite">
      <span>
        We&apos;ve moved from <BannerStrong>pulsechat.tech</BannerStrong> (expiring Jan 8, 2027) to{' '}
        <BannerStrong>getpulsechat.netlify.app</BannerStrong>. Please bookmark this link and re-login or reinstall the app if needed.
      </span>
      <CloseButton type="button" onClick={handleDismiss} aria-label="Dismiss domain notice" title="Dismiss">
        ×
      </CloseButton>
    </BannerBar>
  );
}

export default DomainMigrationBanner;
