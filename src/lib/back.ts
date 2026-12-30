/**
 * Stack of open overlays (sheets, dialogs, menus) so the Android hardware back
 * button closes the topmost popup first, like a native app.
 */

type BackHandler = () => void;

const stack: BackHandler[] = [];

/** Register a handler for the current overlay. Returns a cleanup function. */
export function pushBackHandler(handler: BackHandler): () => void {
  stack.push(handler);
  return () => {
    const idx = stack.lastIndexOf(handler);
    if (idx >= 0) stack.splice(idx, 1);
  };
}

/** Close the topmost overlay. Returns true if one was closed. */
export function handleBackPress(): boolean {
  const handler = stack[stack.length - 1];
  if (!handler) return false;
  stack.pop();
  try {
    handler();
  } catch {
    /* ignore */
  }
  return true;
}
