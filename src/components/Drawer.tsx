import { useStore } from '../store';
import { SidebarPanel } from './Sidebar';

/** Mobile drawer. The sidebar body is shared with the desktop rail. */
export function Drawer() {
  const drawerOpen = useStore((s) => s.drawerOpen);
  const setDrawerOpen = useStore((s) => s.setDrawerOpen);

  if (!drawerOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex md:hidden">
      <div className="absolute inset-0 bg-black/60 animate-fade-in" onClick={() => setDrawerOpen(false)} />
      <aside className="relative z-10 flex h-full w-[300px] max-w-[84vw] flex-col bg-[#0f0f0f] shadow-2xl animate-[vyme-drawer-in_0.26s_cubic-bezier(0.16,1,0.3,1)]">
        <SidebarPanel onNavigate={() => setDrawerOpen(false)} />
      </aside>
    </div>
  );
}
