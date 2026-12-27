import { useRef, useState } from 'react';
import { ChevronRight, DownloadCloud, Edit3, FileText, Plus, X } from 'lucide-react';
import { useStore } from '../store';
import { postJson } from '../lib/api';
import { updateQuery } from '../lib/router';
import { BackButton, Sheet } from '../components/ui';
import { SkillsSection } from './settings/SkillsSection';
import { cn } from '../lib/utils';

/**
 * Skills page, built like the mobile app's screen: a top bar with a back arrow,
 * the title and a plus icon. The plus icon opens a bottom sheet with the add
 * methods (manual, file, marketplace), exactly like the Android app.
 */
export function SkillsScreen({ onBack }: { onBack?: () => void } = {}) {
  const setView = useStore((s) => s.setView);
  const showToast = useStore((s) => s.showToast);

  const [sheetOpen, setSheetOpen] = useState(false);
  const [scope, setScope] = useState<'global' | 'project'>('global');
  const [addNonce, setAddNonce] = useState(0);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [importing, setImporting] = useState(false);
  const importRef = useRef<HTMLInputElement>(null);

  const startManual = () => {
    setSheetOpen(false);
    setAddNonce((n) => n + 1);
  };

  const importFile = async (file: File) => {
    setImporting(true);
    try {
      const text = await file.text();
      await postJson('/api/skills/import', { text, fallbackName: file.name, scope });
      showToast(`Imported ${file.name}`);
      setSheetOpen(false);
      setRefreshNonce((n) => n + 1);
    } catch (e) {
      showToast((e as Error).message, 'error');
    } finally {
      setImporting(false);
    }
  };

  const openMarketplace = () => {
    setSheetOpen(false);
    setView('marketplace');
    updateQuery({ scope: scope === 'project' ? 'project' : null });
  };

  return (
    <div className="absolute inset-0 z-40 overflow-y-auto overscroll-contain bg-[var(--vyme-bg)]">
      <div className="mx-auto min-h-full w-full max-w-[680px] px-4 pt-3 pb-16">
        <div className="flex items-center gap-2">
          <BackButton onClick={() => (onBack ? onBack() : setView('chat'))} />
          <h1 className="min-w-0 flex-1 truncate font-serif-app text-[29px] font-semibold leading-none tracking-tight">Skills</h1>
          <button
            type="button"
            aria-label="Add skill"
            title="Add skill"
            onClick={() => setSheetOpen(true)}
            className="flex h-10 w-10 items-center justify-center rounded-full bg-white/[0.06] text-[var(--vyme-text)] transition hover:bg-white/12"
          >
            <Plus size={20} />
          </button>
        </div>

        <div className="mt-5">
          <SkillsSection
            addNonce={addNonce}
            refreshNonce={refreshNonce}
            hideAddActions
            hideTitle
            initialScope={scope}
          />
        </div>
      </div>

      <Sheet open={sheetOpen} onClose={() => setSheetOpen(false)}>
        <div className="pb-2">
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="font-serif-app text-[20px] font-semibold text-[var(--vyme-text)]">Add skill</div>
              <div className="mt-0.5 font-sans-app text-[12.5px] text-[var(--vyme-muted)]">Pick where it goes, then how to add it.</div>
            </div>
            <button
              type="button"
              aria-label="Close"
              onClick={() => setSheetOpen(false)}
              className="rounded-full p-1.5 text-[var(--vyme-muted)] transition hover:bg-white/10 hover:text-white"
            >
              <X size={17} />
            </button>
          </div>

          <div className="mt-4 flex rounded-full bg-white/[0.06] p-1">
            {(['global', 'project'] as const).map((option) => (
              <button
                key={option}
                type="button"
                onClick={() => setScope(option)}
                className={cn(
                  'flex-1 rounded-full px-3 py-1.5 font-interface text-[13px] capitalize transition-colors',
                  scope === option ? 'bg-[var(--vyme-text)] text-[var(--vyme-bg)]' : 'text-[var(--vyme-muted)] hover:text-[var(--vyme-text)]',
                )}
              >
                {option === 'global' ? 'Global' : 'This project'}
              </button>
            ))}
          </div>

          <div className="mt-3 overflow-hidden rounded-[16px] bg-white/[0.03]">
            <SheetRow
              icon={<Edit3 size={17} />}
              title="Create manually"
              subtitle="Write the name, description and instructions here."
              onClick={startManual}
            />
            <SheetRow
              icon={<FileText size={17} />}
              title="Import SKILL.md"
              subtitle="Read a markdown file with front matter."
              onClick={() => importRef.current?.click()}
              busy={importing}
            />
            <SheetRow
              icon={<DownloadCloud size={17} />}
              title="Browse the marketplace"
              subtitle="Install a published skill from AiCode Pro."
              onClick={openMarketplace}
            />
          </div>

          <input
            ref={importRef}
            type="file"
            accept=".md,text/markdown,text/plain"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void importFile(file);
              e.target.value = '';
            }}
          />
        </div>
      </Sheet>
    </div>
  );
}

function SheetRow({
  icon,
  title,
  subtitle,
  onClick,
  busy,
}: {
  icon: React.ReactNode;
  title: string;
  subtitle: string;
  onClick: () => void;
  busy?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={busy}
      className="settings-item flex w-full items-center gap-3 border-b border-[var(--vyme-border)] px-4 py-3.5 text-left transition last:border-b-0 hover:bg-white/[0.05] disabled:opacity-60"
    >
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] bg-white/[0.07] text-[var(--vyme-text-2)]">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block font-interface text-[14.5px] font-medium text-[var(--vyme-text)]">{busy ? 'Importing…' : title}</span>
        <span className="mt-0.5 block font-sans-app text-[12.5px] leading-snug text-[var(--vyme-muted)]">{subtitle}</span>
      </span>
      <ChevronRight size={17} className="shrink-0 text-[var(--vyme-subtle)]" />
    </button>
  );
}
