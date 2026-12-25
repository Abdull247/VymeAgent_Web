import { ShieldAlert, ShieldCheck, Terminal } from 'lucide-react';
import type { CommandGuardClass, CommandGuardSettings, VymeConfig } from '@shared/types';
import { useStore } from '../../store';
import { Toggle } from '../../components/ui';
import { Card, SectionTitle } from './common';

const DEFAULTS: CommandGuardSettings = { simple: false, heavy: true, destructive: true };

const ROWS: {
  key: CommandGuardClass;
  title: string;
  description: string;
  examples: string;
  icon: React.ReactNode;
}[] = [
  {
    key: 'destructive',
    title: 'Destructive commands',
    description: 'Commands that delete or overwrite data. Ask before these.',
    examples: 'rm -rf, dd, mkfs, truncate, git reset --hard, git push --force, chmod -R, npm publish',
    icon: <ShieldAlert size={15} />,
  },
  {
    key: 'heavy',
    title: 'Large creation and long jobs',
    description: 'Commands that install, build, download or create many files. Ask before these.',
    examples: 'npm install, npm run build, docker build, git clone, curl -o, tar -czf, cp -r, npx',
    icon: <Terminal size={15} />,
  },
  {
    key: 'simple',
    title: 'Simple commands',
    description: 'Read-only commands, small edits, and commands the guard does not recognize. Off by default.',
    examples: 'ls, cat, pwd, grep, echo, git status, git diff, node --version',
    icon: <ShieldCheck size={15} />,
  },
];

export function CommandGuardSection({ config }: { config: VymeConfig }) {
  const saveConfig = useStore((s) => s.saveConfig);
  const showToast = useStore((s) => s.showToast);
  const guard: CommandGuardSettings = { ...DEFAULTS, ...(config.permissions.commandGuard || {}) };

  const set = async (key: CommandGuardClass, value: boolean) => {
    try {
      await saveConfig({
        ...config,
        permissions: { ...config.permissions, commandGuard: { ...guard, [key]: value } },
      });
    } catch {
      showToast('Could not save the permission setting');
    }
  };

  return (
    <div>
      <SectionTitle
        title="Command Guard"
        subtitle="Choose which shell commands ask for confirmation before they run. The card shows above the input bar."
      />
      <Card>
        {ROWS.map((row, i) => (
          <div key={row.key} className={i > 0 ? 'border-t border-[var(--vyme-border)]' : undefined}>
            <div className="flex items-start justify-between gap-4 px-4 py-3.5">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 font-interface text-[14.5px] text-[var(--vyme-text)]">
                  <span className="text-[var(--vyme-muted)]">{row.icon}</span>
                  {row.title}
                </div>
                <div className="mt-0.5 font-sans-app text-[12.5px] leading-relaxed text-[var(--vyme-muted)]">{row.description}</div>
                <div className="mt-1.5 break-words font-mono-app text-[11.5px] leading-relaxed text-[var(--vyme-subtle)]">{row.examples}</div>
              </div>
              <div className="shrink-0 pt-0.5">
                <Toggle checked={guard[row.key]} onChange={(v) => void set(row.key, v)} />
              </div>
            </div>
          </div>
        ))}
      </Card>
      <p className="mt-4 px-1 font-sans-app text-[12.5px] leading-relaxed text-[var(--vyme-muted)]">
        These switches set the default. When the card shows and you press <span className="text-[var(--vyme-text-2)]">Always</span>, that
        command becomes an allow rule and runs without a card from then on, even while its class switch is on. Manage those rules under
        Settings → Permissions.
      </p>
      <p className="mt-2 px-1 font-sans-app text-[12.5px] leading-relaxed text-[var(--vyme-muted)]">
        File writes, file edits and interactive terminals still ask, whatever these switches say.
      </p>
    </div>
  );
}
