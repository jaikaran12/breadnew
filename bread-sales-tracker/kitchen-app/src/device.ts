import { actions, getState } from './store';

// Open pop-ups register here so the phone's Back button closes them first.
const backHandlers: Array<() => void> = [];

export function pushBackHandler(fn: () => void): () => void {
  backHandlers.push(fn);
  return () => {
    const i = backHandlers.lastIndexOf(fn);
    if (i >= 0) backHandlers.splice(i, 1);
  };
}

/** Same behaviour for the phone's Back button and the ← in the app. */
export function handleBack(): void {
  const top = backHandlers[backHandlers.length - 1];
  if (top) {
    top();
    return;
  }
  if (getState().stack.length > 1) actions.back();
}

export function canGoBackInApp(): boolean {
  return backHandlers.length > 0 || getState().stack.length > 1;
}

export function vibrate(ms = 12): void {
  try {
    navigator.vibrate?.(ms);
  } catch {
    // not supported
  }
}
