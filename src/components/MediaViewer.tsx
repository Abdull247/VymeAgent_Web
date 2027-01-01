import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Download, X } from 'lucide-react';
import type { Attachment } from '@shared/types';
import { pushBackHandler } from '../lib/back';
import { apiBase, isNativeApp } from '../lib/servers';
import { openExternalUrl } from '../lib/platform';
import { cn } from '../lib/utils';

export interface MediaItem {
  id: string;
  name: string;
  src: string;
  kind: 'image' | 'video';
}

/** URL the app can load for an attachment: the inline data URL, or the server raw route. */
export function attachmentSrc(attachment: Attachment): string | null {
  if (attachment.dataUrl) return attachment.dataUrl;
  if (attachment.path) return `/api/attachments/raw?path=${encodeURIComponent(attachment.path)}`;
  return null;
}

export function isVideoAttachment(attachment: Attachment): boolean {
  return (attachment.mimeType || '').toLowerCase().startsWith('video/');
}

export function isImageAttachment(attachment: Attachment): boolean {
  if (isVideoAttachment(attachment)) return false;
  if (attachment.isImage) return true;
  return (attachment.mimeType || '').toLowerCase().startsWith('image/');
}

/** Media attachments that the viewer can open, in their original order. */
export function mediaItemsFrom(attachments: Attachment[]): MediaItem[] {
  const items: MediaItem[] = [];
  for (const attachment of attachments) {
    const kind = isVideoAttachment(attachment) ? 'video' : isImageAttachment(attachment) ? 'image' : null;
    if (!kind) continue;
    const src = attachmentSrc(attachment);
    if (!src) continue;
    items.push({ id: attachment.id, name: attachment.name, src, kind });
  }
  return items;
}

/** Ask the server to send the file as a download instead of showing it inline. */
export function downloadUrl(src: string): string {
  if (src.startsWith('data:')) return src;
  return `${src}${src.includes('?') ? '&' : '?'}download=1`;
}

/** Full URL the app shell can open; relative paths go to the active server. */
function absoluteHref(href: string): string {
  if (href.startsWith('data:') || /^[a-z]+:/i.test(href)) return href;
  const path = `${href.startsWith('/') ? '' : '/'}${href}`;
  const base = apiBase();
  return base ? `${base}${path}` : `${window.location.origin}${path}`;
}

/** Save a file. On Android the system browser does the download; the web uses a normal link. */
export async function downloadMedia(item: { name: string; src: string }): Promise<void> {
  const href = downloadUrl(item.src);
  if (isNativeApp() && !href.startsWith('data:')) {
    // The server sends Content-Disposition: attachment, so the WebView saves the file
    // (or opens the system file picker) instead of showing it.
    await openExternalUrl(absoluteHref(href));
    return;
  }
  const link = document.createElement('a');
  link.href = href;
  link.download = item.name;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
}

/** Full screen black viewer with a swipe carousel of images and videos. */
export function MediaViewer({
  items,
  startIndex = 0,
  onClose,
}: {
  items: MediaItem[];
  startIndex?: number;
  onClose: () => void;
}) {
  const [index, setIndex] = useState(() => Math.min(Math.max(0, startIndex), Math.max(0, items.length - 1)));
  const scrollerRef = useRef<HTMLDivElement>(null);
  const current = items[index];

  useEffect(() => pushBackHandler(onClose), [onClose]);

  // Jump to the tapped item without animation when the viewer opens.
  useEffect(() => {
    const el = scrollerRef.current;
    if (el) el.scrollLeft = Math.min(Math.max(0, startIndex), Math.max(0, items.length - 1)) * el.clientWidth;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Pause videos that scrolled out of view.
  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    el.querySelectorAll('video').forEach((video, i) => {
      if (i !== index) video.pause();
    });
  }, [index]);

  const onScroll = () => {
    const el = scrollerRef.current;
    if (!el || el.clientWidth === 0) return;
    const next = Math.round(el.scrollLeft / el.clientWidth);
    if (next !== index && next >= 0 && next < items.length) setIndex(next);
  };

  if (!current) return null;

  return createPortal(
    <div className="animate-fade-in fixed inset-0 z-[95] flex flex-col bg-black text-white">
      <div className="flex shrink-0 items-center justify-between px-3 pt-safe">
        <div className="flex h-12 items-center">
          <span className="rounded-full bg-white/10 px-2.5 py-1 font-mono-app text-[12px] text-white/75">
            {index + 1} / {items.length}
          </span>
        </div>
        <button
          type="button"
          aria-label="Close media viewer"
          onClick={onClose}
          className="flex h-10 w-10 items-center justify-center rounded-full bg-white/10 text-white transition hover:bg-white/20"
        >
          <X size={20} />
        </button>
      </div>

      <div
        ref={scrollerRef}
        onScroll={onScroll}
        className="no-scrollbar flex min-h-0 flex-1 snap-x snap-mandatory overflow-x-auto overflow-y-hidden"
      >
        {items.map((item) => (
          <div key={item.id} className="flex h-full w-full shrink-0 snap-center items-center justify-center px-1">
            {item.kind === 'video' ? (
              <video
                src={item.src}
                controls
                playsInline
                preload="metadata"
                className="max-h-full max-w-full rounded-lg bg-black"
              />
            ) : (
              <img src={item.src} alt={item.name} className="max-h-full max-w-full object-contain" draggable={false} />
            )}
          </div>
        ))}
      </div>

      <div className="flex shrink-0 items-center justify-between gap-3 px-3 pt-2 pb-safe">
        <button
          type="button"
          onClick={() => void downloadMedia(current)}
          className="flex h-11 shrink-0 items-center gap-2 rounded-full bg-white/12 px-4 font-interface text-[14px] text-white transition hover:bg-white/20"
        >
          <Download size={18} />
          Download
        </button>
        <span className={cn('min-w-0 flex-1 truncate text-right font-interface text-[12.5px] text-white/55')}>{current.name}</span>
      </div>
      <div className="h-3" />
    </div>,
    document.body,
  );
}
