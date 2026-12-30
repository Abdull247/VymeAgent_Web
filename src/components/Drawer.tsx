import { useStore } from '../store';
import { SidebarPanel } from './Sidebar';
import { cn } from '../lib/utils';

/** Mobile drawer. Always mounted so opening and closing animate the same way. */
export function Drawer() {
  const drawerOpen = useStore((s) => s.drawerOpen);
  const setDrawerOpen = useStore((s) => s.setDrawerOpen);

  return (
    <div
      className={cn('fixed inset-0 z-50 md:hidden', drawerOpen ? 'pointer-events-auto' : 'pointer-events-none')}
      aria-hidden={!drawerOpen}
    >
      <div
        className={cn(
          'absolute inset-0 bg-black/60 transition-opacity duration-300 ease-out',
          drawerOpen ? 'opacity-100' : 'opacity-0',
        )}
        onClick={() => setDrawerOpen(false)}
      />
      <aside
        className={cn(
          'absolute inset-y-0 left-0 z-10 flex w-[300px] max-w-[84vw] flex-col overflow-hidden bg-[#0f0f0f] pt-[var(--safe-top)] pb-[var(--safe-bottom)] shadow-2xl transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] will-change-transform',
          drawerOpen ? 'translate-x-0' : '-translate-x-full',
        )}
      >
        <div className="min-h-0 flex-1">
          <SidebarPanel onNavigate={() => setDrawerOpen(false)} />
        </div>
      </aside>
    </div>
  );
}
