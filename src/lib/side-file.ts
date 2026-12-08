import { useSyncExternalStore } from "react";

/** perso: the file shown in the right-hand side viewer, beside the chat. One at a time: opening another replaces it,
 * and closing it (or switching conversation) unmounts its preview, which frees its blob, media and PDF. */
export interface SideFile {
  path: string;
  name: string;
  message: { threadId: string; messageId: string };
}

let current: SideFile | null = null;
let hosts = 0;
const listeners = new Set<() => void>();
const emit = () => { for (const listener of listeners) listener(); };
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const snapshot = () => current;

export function useSideFile(): SideFile | null {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

export function sideFileNow(): SideFile | null {
  return current;
}

/** Whether a side viewer is mounted in this window; without one, files keep opening in a dialog. */
export function sideFileHosted(): boolean {
  return hosts > 0;
}

const hostedSnapshot = () => hosts > 0;
export function useSideFileHosted(): boolean {
  return useSyncExternalStore(subscribe, hostedSnapshot, hostedSnapshot);
}

/** The app mounts one host (in a layout effect); it returns its own unregister. */
export function registerSideFileHost(): () => void {
  hosts += 1;
  emit();
  return () => { hosts = Math.max(0, hosts - 1); emit(); };
}

export function openSideFile(file: SideFile): void {
  if (current && current.path === file.path && current.message.threadId === file.message.threadId && current.message.messageId === file.message.messageId) return;
  current = { ...file };
  emit();
}

export function closeSideFile(): void {
  if (!current) return;
  current = null;
  emit();
}
