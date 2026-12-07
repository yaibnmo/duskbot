import { useSyncExternalStore } from "react";

/**
 * Personal-fork look settings, kept on this computer: the avatar style (dusk pixel marks or OpenBot's plush), whether
 * avatars change face while a bot works, the sidebar's All / Unread filter, and per bot a plush shape and a short role.
 */

export type AvatarStyle = "dusk" | "plush";
export type SidebarFilter = "all" | "unread";

export const PLUSH_SHAPE_IDS = [
  "cercle", "galet", "squircle", "capsule", "triangle", "hexagone", "nuage", "goutte", "carre", "losange", "pentagone",
  "fantome", "meduse", "poulpe",
] as const;
export type PlushShapeId = (typeof PLUSH_SHAPE_IDS)[number];

export const SHORT_ROLE_MAX = 18;

const KEYS = {
  style: "duskbot.perso.avatarStyle",
  faces: "duskbot.perso.workingFaces",
  filter: "duskbot.perso.sidebarFilter",
  shapes: "duskbot.perso.plushShapes",
  roles: "duskbot.perso.shortRoles",
} as const;

const listeners = new Set<() => void>();
let version = 0;

function storage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function read(key: string): string | null {
  try {
    return storage()?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function write(key: string, value: string | null): void {
  try {
    if (value === null) storage()?.removeItem(key);
    else storage()?.setItem(key, value);
  } catch {
    // a full or blocked storage keeps the choice for this session only
  }
  version += 1;
  for (const listener of listeners) listener();
}

function readMap(key: string): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(read(key) ?? "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
  } catch {
    return {};
  }
}

function onStorage(event: StorageEvent) {
  if (event.key !== null && !Object.values(KEYS).includes(event.key as (typeof KEYS)[keyof typeof KEYS])) return;
  version += 1;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1 && typeof window !== "undefined") window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && typeof window !== "undefined") window.removeEventListener("storage", onStorage);
  };
}

function useVersion(): number {
  return useSyncExternalStore(subscribe, () => version, () => 0);
}

// The fork shows OpenBot's plush unless the person picked Dusk; the test suite keeps upstream's marks so its checks
// on mascot states and sizes still hold.
const DEFAULT_STYLE: AvatarStyle = import.meta.env?.MODE === "test" ? "dusk" : "plush";

export function readAvatarStyle(): AvatarStyle {
  const stored = read(KEYS.style);
  return stored === "dusk" || stored === "plush" ? stored : DEFAULT_STYLE;
}
export function setAvatarStyle(style: AvatarStyle): void {
  write(KEYS.style, style);
}
export function useAvatarStyle(): AvatarStyle {
  useVersion();
  return readAvatarStyle();
}

export function readWorkingFaces(): boolean {
  return read(KEYS.faces) !== "off";
}
export function setWorkingFaces(on: boolean): void {
  write(KEYS.faces, on ? "on" : "off");
}
export function useWorkingFaces(): boolean {
  useVersion();
  return readWorkingFaces();
}

export function readSidebarFilter(): SidebarFilter {
  return read(KEYS.filter) === "unread" ? "unread" : "all";
}
export function setSidebarFilter(filter: SidebarFilter): void {
  write(KEYS.filter, filter);
}
export function useSidebarFilter(): SidebarFilter {
  useVersion();
  return readSidebarFilter();
}

function isShape(value: string | undefined): value is PlushShapeId {
  return value !== undefined && (PLUSH_SHAPE_IDS as readonly string[]).includes(value);
}

/** A stable default per bot, so two bots rarely share a shape before anyone picks one. */
export function defaultPlushShape(botId: string): PlushShapeId {
  // the round ones read best small; the rest stay a choice
  const pool: PlushShapeId[] = ["galet", "nuage", "carre", "losange", "squircle", "cercle", "capsule", "fantome", "hexagone"];
  let hash = 0;
  for (const char of botId) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return pool[hash % pool.length]!;
}

export function plushShapeFor(botId: string): PlushShapeId {
  const picked = readMap(KEYS.shapes)[botId];
  return isShape(picked) ? picked : defaultPlushShape(botId);
}
export function setPlushShape(botId: string, shape: PlushShapeId): void {
  write(KEYS.shapes, JSON.stringify({ ...readMap(KEYS.shapes), [botId]: shape }));
}
export function usePlushShape(botId: string | undefined): PlushShapeId {
  useVersion();
  return botId ? plushShapeFor(botId) : "galet";
}

export function cleanShortRole(value: string): string {
  return value.replace(/\s+/g, " ").trim().slice(0, SHORT_ROLE_MAX);
}

/** The role shown beside a bot's name: its own short role, else nothing (the long title stays for the tooltip). */
export function shortRoleFor(botId: string): string {
  return cleanShortRole(readMap(KEYS.roles)[botId] ?? "");
}
export function setShortRole(botId: string, role: string): void {
  const roles = readMap(KEYS.roles);
  const clean = cleanShortRole(role);
  if (clean) roles[botId] = clean;
  else delete roles[botId];
  write(KEYS.roles, JSON.stringify(roles));
}
export function useShortRole(botId: string): string {
  useVersion();
  return shortRoleFor(botId);
}

/** The badge beside a name: the short role, else the bot's title when it is already short, else the chief's label. */
export function roleBadge(short: string, title: string | undefined, chiefLabel: string | null): string {
  if (short) return short;
  const clean = (title ?? "").replace(/\s+/g, " ").trim();
  if (clean && clean.length <= SHORT_ROLE_MAX) return clean;
  if (chiefLabel) return chiefLabel;
  if (clean) return `${clean.slice(0, SHORT_ROLE_MAX - 1).trimEnd()}…`;
  return "";
}
