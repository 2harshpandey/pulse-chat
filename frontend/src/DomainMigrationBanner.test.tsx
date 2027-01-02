import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import DomainMigrationBanner from './DomainMigrationBanner';

describe('DomainMigrationBanner', () => {
  const originalGetBCR = HTMLElement.prototype.getBoundingClientRect;

  beforeEach(() => {
    window.localStorage.clear();
    document.documentElement.style.removeProperty('--migration-banner-height');
    HTMLElement.prototype.getBoundingClientRect = vi.fn(() => ({
      width: 1280,
      height: 44,
      top: 0,
      left: 0,
      right: 1280,
      bottom: 44,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }));
  });

  afterEach(() => {
    HTMLElement.prototype.getBoundingClientRect = originalGetBCR;
    document.documentElement.style.removeProperty('--migration-banner-height');
    cleanup();
  });

  it('publishes --migration-banner-height while visible on banner routes and resets on dismiss', () => {
    render(<DomainMigrationBanner pathname="/room" />);

    expect(screen.getByRole('status')).toBeInTheDocument();
    expect(document.documentElement.style.getPropertyValue('--migration-banner-height')).toBe('44px');

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss domain notice' }));
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(document.documentElement.style.getPropertyValue('--migration-banner-height')).toBe('0px');
  });

  it('sets --migration-banner-height to 0px on non-banner routes and on unmount', () => {
    const { rerender, unmount } = render(<DomainMigrationBanner pathname="/room" />);
    expect(document.documentElement.style.getPropertyValue('--migration-banner-height')).toBe('44px');

    rerender(<DomainMigrationBanner pathname="/room/global" />);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(document.documentElement.style.getPropertyValue('--migration-banner-height')).toBe('0px');

    rerender(<DomainMigrationBanner pathname="/about-developer" />);
    expect(document.documentElement.style.getPropertyValue('--migration-banner-height')).toBe('44px');

    unmount();
    expect(document.documentElement.style.getPropertyValue('--migration-banner-height')).toBe('0px');
  });
});
