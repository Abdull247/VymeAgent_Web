import { memo, useMemo, useState, type ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeHighlight from 'rehype-highlight';
import { Check, Copy } from 'lucide-react';
import { cn } from '../lib/utils';

function nodeText(node: ReactNode): string {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(nodeText).join('');
  if (typeof node === 'object' && 'props' in (node as any)) {
    return nodeText((node as any).props?.children);
  }
  return '';
}

function extractLang(node: ReactNode): string | undefined {
  if (!node || typeof node !== 'object') return undefined;
  const props = (node as any).props;
  const cls: string = props?.className || '';
  const m = /language-([\w+-]+)/.exec(cls);
  if (m) return m[1];
  if (props?.children) return extractLang(props.children);
  return undefined;
}

function CodeBlock({ children }: { children?: ReactNode }) {
  const [copied, setCopied] = useState(false);
  const text = useMemo(() => nodeText(children), [children]);
  const lang = useMemo(() => extractLang(children), [children]);
  const copy = () => {
    navigator.clipboard?.writeText(text).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    });
  };
  return (
    <div className="group relative my-3 overflow-hidden rounded-[10px] border border-[var(--vyme-border)] bg-[#161616]">
      <div className="flex items-center justify-between px-3 py-1.5 text-[11px] text-[var(--vyme-muted)] font-mono-app">
        <span>{lang || 'code'}</span>
        <button type="button" onClick={copy} className="flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-white/10 hover:text-white">
          {copied ? <Check size={13} /> : <Copy size={13} />}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <div className="overflow-x-auto">
        <pre className="!m-0 !rounded-none !border-0 !bg-transparent !p-3 !text-[13px]">{children}</pre>
      </div>
    </div>
  );
}

interface MarkdownProps {
  content: string;
  className?: string;
}

export const Markdown = memo(function Markdown({ content, className }: MarkdownProps) {
  return (
    <div className={cn('md-body', className)}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[[rehypeHighlight, { detect: false, ignoreMissing: true }]]}
        components={{
          pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
          a: ({ children, href }) => (
            <a href={href} target="_blank" rel="noreferrer noopener">
              {children}
            </a>
          ),
          table: ({ children }) => (
            <div className="overflow-x-auto">
              <table>{children}</table>
            </div>
          ),
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
});
