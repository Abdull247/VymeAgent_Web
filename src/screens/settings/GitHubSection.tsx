import { useEffect, useState } from 'react';
import { Github, KeyRound, Save } from 'lucide-react';
import type { VymeConfig } from '@shared/types';
import { postJson } from '../../lib/api';
import { useStore } from '../../store';
import { Spinner } from '../../components/ui';
import { Card, Field, SectionTitle, inputCls } from './common';

export function GitHubSection({ config }: { config: VymeConfig }) {
  const saveConfig = useStore((s) => s.saveConfig);
  const showToast = useStore((s) => s.showToast);
  const [token, setToken] = useState(config.github?.token || '');
  const [repo, setRepo] = useState(config.github?.defaultRepo || '');
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [show, setShow] = useState(false);

  useEffect(() => {
    setToken(config.github?.token || '');
    setRepo(config.github?.defaultRepo || '');
  }, [config.github?.token, config.github?.defaultRepo]);

  const save = async () => {
    setSaving(true);
    try {
      await saveConfig({ ...config, github: { token: token.trim(), defaultRepo: repo.trim() } });
      showToast('GitHub settings saved');
    } catch {
      /* toast handled in store */
    } finally {
      setSaving(false);
    }
  };

  const test = async () => {
    setTesting(true);
    try {
      const res = await postJson<{ ok: boolean; message?: string; error?: string }>('/api/github/test', { token: token.trim(), repo: repo.trim() });
      showToast(res.message || 'GitHub connection works');
    } catch (e) {
      showToast((e as Error).message, 'error');
    } finally {
      setTesting(false);
    }
  };

  const dirty = token.trim() !== (config.github?.token || '') || repo.trim() !== (config.github?.defaultRepo || '');

  return (
    <div>
      <SectionTitle
        title="GitHub"
        subtitle="Used by the github (read) and githubWrite (write) tools. The default repository falls back to the workspace git remote when empty. The GITHUB_TOKEN environment variable also works."
      />
      <Card className="space-y-4 p-4">
        <Field label="Personal access token" hint="Stored locally in ~/.vyme/vyme.json. Fine-grained or classic tokens both work. Read access needs repo scope for private repositories.">
          <div className="relative">
            <KeyRound size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--vyme-muted)]" />
            <input
              type={show ? 'text' : 'password'}
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder="ghp_… or github_pat_…"
              autoComplete="off"
              spellCheck={false}
              className={`${inputCls} pl-9 pr-16 font-mono-app text-[13px]`}
            />
            <button
              type="button"
              onClick={() => setShow((v) => !v)}
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full px-2.5 py-1 font-interface text-[12px] text-[var(--vyme-muted)] transition hover:bg-white/10 hover:text-[var(--vyme-text)]"
            >
              {show ? 'Hide' : 'Show'}
            </button>
          </div>
        </Field>
        <Field label="Default repository (optional)" hint="owner/repo. Leave empty to use the current workspace git remote.">
          <input value={repo} onChange={(e) => setRepo(e.target.value)} placeholder="Abdull247/VymeAgent_Web" spellCheck={false} className={`${inputCls} font-mono-app text-[13px]`} />
        </Field>
      </Card>
      <div className="mt-4 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => void save()}
          disabled={saving || !dirty}
          className="inline-flex items-center gap-2 rounded-full bg-white px-4 py-2 font-interface text-[13.5px] font-medium text-black transition hover:bg-white/90 disabled:opacity-50"
        >
          {saving ? <Spinner size={13} /> : <Save size={14} />} Save
        </button>
        <button
          type="button"
          onClick={() => void test()}
          disabled={testing || !token.trim()}
          className="inline-flex items-center gap-2 rounded-full border border-[var(--vyme-border)] bg-white/[0.04] px-4 py-2 font-interface text-[13.5px] text-[var(--vyme-text)] transition hover:bg-white/[0.08] disabled:opacity-50"
        >
          {testing ? <Spinner size={13} /> : <Github size={14} />} Test connection
        </button>
      </div>
      <p className="mt-4 px-1 font-sans-app text-[12.5px] leading-relaxed text-[var(--vyme-muted)]">
        Read actions: list_issues, get_issue, list_issue_comments, list_pulls, get_pull, get_pull_diff, list_checks. Write actions ask for confirmation before running: create_issue, update_issue, comment_issue, create_pull, review_pull, merge_pull.
      </p>
    </div>
  );
}
