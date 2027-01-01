import { useRef, useState } from 'react';
import { Download, Eye, FileText, Paperclip, Play } from 'lucide-react';
import type { Attachment } from '@shared/types';
import { useStore } from '../store';
import { isAndroidApp } from '../lib/servers';
import { cn, formatBytes } from '../lib/utils';
import { Sheet } from './ui';
import {
  MediaViewer,
  attachmentSrc,
  downloadMedia,
  isImageAttachment,
  mediaItemsFrom,
} from './MediaViewer';

/**
 * Attachments shown in a message: square tiles (image preview, or file extension
 * and name) that open the full screen viewer. Tool rows show wide media tiles
 * plus a file row with size and path. On the Android app a long press opens a
 * small action sheet.
 */
export function AttachmentList({
  attachments,
  compact,
  mediaTiles,
  className,
}: {
  attachments: Attachment[];
  /** Inside the user bubble: colors that follow the bubble text. */
  compact?: boolean;
  /** Tool rows: show media as a wide rectangle instead of a thumbnail row, like the native app. */
  mediaTiles?: boolean;
  className?: string;
}) {
  const media = mediaItemsFrom(attachments);
  // Message bubbles list one file per line (native look); tool rows show wide media tiles.
  const files = mediaTiles ? attachments.filter((a) => !media.some((m) => m.id === a.id)) : attachments;
  const rows = mediaTiles ? files : attachments;
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);
  const [actionTarget, setActionTarget] = useState<Attachment | null>(null);
  const attachToComposer = useStore((s) => s.attachToComposer);
  const showToast = useStore((s) => s.showToast);
  // Long press is a touch gesture for the Android app. Desktop keeps the mouse menu.
  const native = isAndroidApp();

  const suppressClick = useRef(false);
  const pressTimer = useRef<number | null>(null);
  const pressStart = useRef({ x: 0, y: 0 });

  const clearPress = () => {
    if (pressTimer.current != null) window.clearTimeout(pressTimer.current);
    pressTimer.current = null;
  };

  /** Long press only on the Android app; the web keeps its normal context menu. */
  const longPressProps = (attachment: Attachment) =>
    native
      ? {
          onPointerDown: (e: React.PointerEvent) => {
            clearPress();
            pressStart.current = { x: e.clientX, y: e.clientY };
            pressTimer.current = window.setTimeout(() => {
              pressTimer.current = null;
              suppressClick.current = true;
              setActionTarget(attachment);
            }, 420);
          },
          onPointerMove: (e: React.PointerEvent) => {
            if (pressTimer.current == null) return;
            const dx = Math.abs(e.clientX - pressStart.current.x);
            const dy = Math.abs(e.clientY - pressStart.current.y);
            if (dx > 10 || dy > 10) clearPress();
          },
          onPointerUp: clearPress,
          onPointerCancel: clearPress,
          onPointerLeave: clearPress,
          onContextMenu: (e: React.MouseEvent) => e.preventDefault(),
        }
      : {};

  const guardClick = (run: () => void) => {
    if (suppressClick.current) {
      suppressClick.current = false;
      return;
    }
    run();
  };

  const bubbleTone = compact
    ? {
        borderColor: 'color-mix(in srgb, var(--vyme-bubble-fg) 18%, transparent)',
        background: 'color-mix(in srgb, var(--vyme-bubble-fg) 7%, transparent)',
        color: 'var(--vyme-bubble-fg)',
      }
    : undefined;
  const mutedStyle = compact ? { color: 'color-mix(in srgb, var(--vyme-bubble-fg) 65%, transparent)' } : undefined;

  if (attachments.length === 0) return null;

  const mediaIndexOf = (attachment: Attachment) => media.findIndex((m) => m.id === attachment.id);

  const onDownload = (attachment: Attachment) => {
    const src = attachmentSrc(attachment);
    if (!src) {
      showToast('This file is not available for download.', 'error');
      return;
    }
    void downloadMedia({ name: attachment.name, src }).catch(() => showToast('Download failed', 'error'));
  };

  return (
    <div className={cn('space-y-2', className)}>
      {!mediaTiles && (
        <div className="flex flex-wrap justify-end gap-2">
          {attachments.map((attachment) => {
            const mediaIndex = mediaIndexOf(attachment);
            const item = mediaIndex >= 0 ? media[mediaIndex] : null;
            return (
              <button
                key={attachment.id}
                type="button"
                {...longPressProps(attachment)}
                onClick={() =>
                  guardClick(() => {
                    if (mediaIndex >= 0) setViewerIndex(mediaIndex);
                    else setActionTarget(attachment);
                  })
                }
                className="relative h-[116px] w-[116px] shrink-0 overflow-hidden rounded-[18px] border border-white/10 bg-white/[0.035] text-left transition active:scale-[0.98]"
              >
                {item ? (
                  item.kind === 'image' ? (
                    <img src={item.src} alt={item.name} className="h-full w-full object-cover" draggable={false} />
                  ) : (
                    <>
                      <video src={item.src} muted playsInline preload="metadata" className="h-full w-full object-cover" />
                      <span className="absolute inset-0 flex items-center justify-center">
                        <span className="flex h-9 w-9 items-center justify-center rounded-full bg-black/55 text-white">
                          <Play size={17} fill="currentColor" />
                        </span>
                      </span>
                    </>
                  )
                ) : (
                  <>
                    <span className="absolute top-2 left-2 rounded-full border border-white/15 px-2 py-[3px] font-interface text-[11px] tracking-wide text-[var(--vyme-text-2)]">
                      {extLabel(attachment.name)}
                    </span>
                    <span className="absolute inset-x-2 bottom-2 truncate font-interface text-[12.5px] text-[var(--vyme-text)]">
                      {attachment.name}
                    </span>
                  </>
                )}
              </button>
            );
          })}
        </div>
      )}

      {mediaTiles && media.length > 0 && (
        <div className="no-scrollbar flex gap-2 overflow-x-auto">
          {media.map((item) => {
            const attachment = attachments.find((a) => a.id === item.id);
            if (!attachment) return null;
            return (
              <button
                key={item.id}
                type="button"
                {...longPressProps(attachment)}
                onClick={() => guardClick(() => setViewerIndex(mediaIndexOf(attachment)))}
                className={cn(
                  'relative shrink-0 overflow-hidden rounded-[14px] border transition active:scale-[0.99]',
                  'h-[164px] w-[240px] border-white/10',
                )}
                style={bubbleTone}
              >
                {item.kind === 'image' ? (
                  <img src={item.src} alt={item.name} className="h-full w-full object-cover" draggable={false} />
                ) : (
                  <>
                    <video src={item.src} muted playsInline preload="metadata" className="h-full w-full object-cover" />
                    <span className="absolute inset-0 flex items-center justify-center">
                      <span className="flex h-9 w-9 items-center justify-center rounded-full bg-black/55 text-white">
                        <Play size={17} fill="currentColor" />
                      </span>
                    </span>
                  </>
                )}
                <span
                  className="absolute inset-x-0 bottom-0 truncate bg-gradient-to-t from-black/70 to-transparent px-2 pt-5 pb-1.5 text-left font-interface text-[11px] text-white"
                >
                  {item.name}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {mediaTiles && rows.length > 0 && (
        <div className="space-y-1.5">
          {rows.map((attachment) => {
            const mediaIndex = mediaIndexOf(attachment);
            const src = mediaIndex >= 0 ? media.find((m) => m.id === attachment.id)?.src : '';
            const isImage = Boolean(src) && isImageAttachment(attachment);
            return (
            <button
              key={attachment.id}
              type="button"
              {...longPressProps(attachment)}
              onClick={() =>
                guardClick(() => {
                  if (mediaIndex >= 0) setViewerIndex(mediaIndex);
                  else setActionTarget(attachment);
                })
              }
              className={cn(
                'flex w-full items-center gap-2.5 rounded-[14px] border px-2.5 py-2 text-left transition active:scale-[0.995]',
                !compact && 'border-white/10 bg-white/[0.045]',
              )}
              style={bubbleTone}
            >
              <span
                className={cn(
                  'flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-[10px]',
                  compact ? '' : 'bg-white/[0.07] text-[var(--vyme-text-2)]',
                )}
                style={compact ? { background: 'color-mix(in srgb, var(--vyme-bubble-fg) 12%, transparent)' } : undefined}
              >
                {isImage ? (
                  <img src={src} alt="" className="h-full w-full object-cover" draggable={false} />
                ) : mediaIndex >= 0 ? (
                  <Play size={15} fill="currentColor" />
                ) : (
                  <FileText size={17} />
                )}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate font-interface text-[13.5px]">{attachment.name}</span>
                <span className="mt-0.5 block truncate font-mono-app text-[10.5px]" style={mutedStyle}>
                  {formatBytes(attachment.sizeBytes)}
                  {attachment.path ? ` · ${attachment.path}` : ''}
                </span>
              </span>
            </button>
            );
          })}
        </div>
      )}

      {viewerIndex != null && media.length > 0 && (
        <MediaViewer items={media} startIndex={viewerIndex} onClose={() => setViewerIndex(null)} />
      )}

      <Sheet open={Boolean(actionTarget)} onClose={() => setActionTarget(null)} title={actionTarget?.name || 'Attachment'}>
        <div className="-mx-2 space-y-0.5">
          {actionTarget && mediaIndexOf(actionTarget) >= 0 && (
            <ActionRow
              icon={<Eye size={18} />}
              label="Open"
              onClick={() => {
                const target = actionTarget;
                setActionTarget(null);
                setViewerIndex(mediaIndexOf(target));
              }}
            />
          )}
          <ActionRow
            icon={<Download size={18} />}
            label="Download"
            onClick={() => {
              if (actionTarget) onDownload(actionTarget);
              setActionTarget(null);
            }}
          />
          <ActionRow
            icon={<Paperclip size={18} />}
            label="Attach to chat"
            onClick={() => {
              if (actionTarget) attachToComposer(actionTarget);
              setActionTarget(null);
            }}
          />
          {actionTarget?.path && (
            <div className="px-3 pt-2 font-mono-app text-[11px] break-all text-[var(--vyme-subtle)]">{actionTarget.path}</div>
          )}
        </div>
      </Sheet>
    </div>
  );
}

function extLabel(name: string) {
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 ? name.slice(dot + 1) : '';
  return ext && ext.length <= 5 ? ext.toUpperCase() : 'FILE';
}

function ActionRow({ icon, label, onClick }: { icon: React.ReactNode; label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex min-h-[48px] w-full items-center gap-3 rounded-[10px] px-3 text-left transition hover:bg-white/[0.06] active:bg-white/[0.09]"
    >
      <span className="flex h-5 w-5 shrink-0 items-center justify-center text-[var(--vyme-text-2)]">{icon}</span>
      <span className="flex-1 font-sans-app text-[16px] text-[var(--vyme-text)]">{label}</span>
    </button>
  );
}

