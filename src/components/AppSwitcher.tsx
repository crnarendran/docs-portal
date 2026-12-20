'use client';

import { useEffect, useRef, useState } from 'react';
import { useAuth } from '@/context/AuthContext';
import { CURRENT_APP_ID, groupApps, hasOthers, type AppEntry } from '@/lib/apps';

// The icon is drawn as a mask filled with the app's accent, so its markup never
// enters this page's DOM.
const iconStyle = (app: AppEntry) => {
  const image = `url("data:image/svg+xml,${encodeURIComponent(app.icon)}")`;
  return { backgroundColor: app.accent, maskImage: image, WebkitMaskImage: image, maskSize: 'contain', WebkitMaskSize: 'contain' };
};

const Icon = ({ app }: { app: AppEntry }) => <span aria-hidden="true" className="w-5 h-5 shrink-0" style={iconStyle(app)} />;

const ITEM = 'flex items-center gap-3 px-2 py-2 rounded text-sm';

/**
 * APP-3: links to the other apps. `panel` sits at the top of the side panel and
 * opens in place; `bar` is the grid button of the collapsed top bar and opens
 * over the page. It only links: each app checks its own sign-in.
 */
export function AppSwitcher({ apps, variant }: { apps: AppEntry[]; variant: 'panel' | 'bar' }) {
  const { isHousehold } = useAuth(); // from the sign-in already made: no extra read
  const [isOpen, setIsOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    panelRef.current?.querySelector('a')?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setIsOpen(false);
      buttonRef.current?.focus();
    };
    const onClick = (e: MouseEvent) => {
      const target = e.target as Node;
      if (!panelRef.current?.contains(target) && !buttonRef.current?.contains(target)) setIsOpen(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('click', onClick);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('click', onClick);
    };
  }, [isOpen]);

  const groups = groupApps(apps, { currentId: CURRENT_APP_ID, household: isHousehold });
  if (!hasOthers(groups, CURRENT_APP_ID)) return null;

  return (
    <div className="shrink-0">
      <button
        ref={buttonRef}
        type="button"
        onClick={() => setIsOpen((v) => !v)}
        aria-label="Switch app"
        title="Switch app"
        aria-expanded={isOpen}
        className={
          variant === 'bar'
            ? 'p-1.5 rounded hover:bg-white/10 text-gray-300'
            : 'w-full flex items-center gap-2 px-2 py-1.5 rounded border border-gray-700 text-sm text-gray-200 hover:bg-emerald-400/10 hover:border-emerald-500/50'
        }
      >
        <svg aria-hidden="true" className="w-4 h-4" viewBox="0 0 24 24" fill="currentColor">
          <path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z" />
        </svg>
        {variant === 'panel' && <span>Switch app</span>}
      </button>

      {isOpen && (
        <div
          ref={panelRef}
          role="region"
          aria-label="Apps"
          className={
            variant === 'bar'
              ? // placed against the sticky top bar, so it stays on screen at any width
                'absolute right-3 top-14 z-50 w-72 max-w-[calc(100vw-1.5rem)] max-h-[calc(100dvh-4rem)] overflow-y-auto rounded-md border border-white/10 bg-zinc-950 p-3 shadow-xl'
              : 'mt-2 rounded-md border border-white/10 p-2'
          }
        >
          <h2 className="px-2 mb-1 text-sm font-bold text-gray-100">Apps</h2>
          {groups.map((group) => (
            <section key={group.project} className="mt-2">
              <h3 className="px-2 text-xs font-semibold text-gray-400 uppercase tracking-wider">{group.label}</h3>
              {group.apps.map((app) => {
                const inner = (
                  <>
                    <Icon app={app} />
                    <span className="truncate">{app.title}</span>
                  </>
                );
                if (app.id === CURRENT_APP_ID) {
                  return (
                    <div key={app.id} aria-current="page" className={`${ITEM} text-gray-100 bg-white/5`}>
                      {inner}
                      <span className="ml-auto shrink-0 text-xs text-gray-400">You&apos;re here</span>
                    </div>
                  );
                }
                // APP-4: warn that there is no way back from that app's own pages
                const noMenu = app.switcher !== true;
                return (
                  <a
                    key={app.id}
                    href={app.url}
                    title={noMenu ? `Open ${app.title} (no app menu there)` : `Open ${app.title}`}
                    aria-label={noMenu ? `${app.title} (no app menu there)` : undefined}
                    className={`${ITEM} text-gray-300 hover:bg-emerald-400/10 hover:text-emerald-400`}
                  >
                    {inner}
                    {noMenu && (
                      <span aria-hidden="true" className="ml-auto shrink-0 text-xs text-gray-400">
                        ↗
                      </span>
                    )}
                  </a>
                );
              })}
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
