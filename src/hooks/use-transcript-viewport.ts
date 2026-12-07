import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DependencyList,
  type PointerEvent,
  type TouchEvent,
  type WheelEvent,
} from "react";
import { BOTTOM_FOLLOW_THRESHOLD, shouldResumeBottomFollow, useBottomFollowResize } from "@/lib/bottom-follow";
import { useFocusMessage } from "@/lib/focus-message";
import {
  PAGE_SHARE,
  PHONE_TRANSCRIPT_WINDOW_SIZE,
  TRANSCRIPT_WINDOW_SIZE,
  boundedWindow,
  expandWindowStart,
  focusWindowRange,
  followWindowStart,
  laterWindow,
  olderPageWindow,
  resolveTranscriptWindow,
  tailWindowStart,
} from "@/lib/transcript-window";
import { reducedMotion } from "@/lib/onboarding";
import { useArrivalFlow } from "@/hooks/use-arrival-flow";
import { useStore } from "@/state/store";
import { phoneApp } from "@/lib/store-app";

export const AUTO_EXPAND_TOP_THRESHOLD = 250;
const UNREAD_LINE_GAP = 12;

/** A row's drawn box: a `display: contents` row has none of its own, so its last drawn child stands for it, the
 * message itself rather than a day line or stamp above it, which a page landing above can take away. */
function rowBox(row: Element, depth = 0): DOMRect | null {
  const box = row.getBoundingClientRect();
  if (box.height > 0 || box.width > 0) return box;
  if (depth >= 3) return null;
  for (let child = row.lastElementChild; child; child = child.previousElementSibling) {
    const inner = rowBox(child, depth + 1);
    if (inner) return inner;
  }
  return null;
}

/** `at` is the row's top in the scroller's content, so neither scrolling nor the column drawn `lift` px above its place
 * moves it: only rows above it mounting, going or changing height do. */
type ScrollAnchor = { key: string; height: number; scroll: number; id?: string; at?: number; edge: "top" | "bottom" };

const contentOrigin = (el: HTMLElement, lift: number) => el.getBoundingClientRect().top - el.scrollTop - lift;

/** The first (or last, when paging forward) row on screen and where it sits, so a page of rows mounted or let go above
 * or below keeps it in place. */
function scrollAnchor(el: HTMLElement, key: string, edge: "top" | "bottom" = "top", lift = 0): ScrollAnchor {
  const anchor: ScrollAnchor = { key, height: el.scrollHeight, scroll: el.scrollTop, edge };
  if (typeof el.querySelectorAll !== "function") return anchor;
  const rect = el.getBoundingClientRect();
  const origin = contentOrigin(el, lift);
  const rows = el.querySelectorAll<HTMLElement>("[data-mid]");
  if (edge === "bottom") {
    for (let i = rows.length - 1; i >= 0; i--) {
      const row = rows[i]!;
      const box = rowBox(row);
      if (!box || box.top >= rect.bottom) continue;
      return { ...anchor, id: row.dataset.mid, at: box.top - origin };
    }
    return anchor;
  }
  for (const row of rows) {
    const box = rowBox(row);
    if (!box || box.bottom <= rect.top) continue;
    return { ...anchor, id: row.dataset.mid, at: box.top - origin };
  }
  return anchor;
}

/** How far the anchor's row moved down the content, or null once it is no longer mounted. */
function rowShift(el: HTMLElement, anchor: ScrollAnchor, lift: number): number | null {
  const row = anchor.id && anchor.at !== undefined ? el.querySelector(`[data-mid=${JSON.stringify(anchor.id)}]`) : null;
  const box = row && rowBox(row);
  return box ? box.top - contentOrigin(el, lift) - anchor.at! : null;
}

function anchorShift(el: HTMLElement, anchor: ScrollAnchor, lift: number): number {
  // If a forward page dropped the only visible anchor row, stay put rather than slamming scrollTop to 0.
  return rowShift(el, anchor, lift) ?? (anchor.edge === "bottom" ? 0 : el.scrollHeight - anchor.height);
}

/** WebKit on iOS drops a scrollTop written while a finger or a fling is moving the list (the fling carries on from where
 * it was), so there the content is drawn shifted until the list comes to rest. */
const scrollWritesLostMidFling = () =>
  globalThis.document?.documentElement?.dataset?.mobileApp === "ios" || /iP(hone|ad|od)/.test(globalThis.navigator?.userAgent ?? "");
const FLING_REST_MS = 120;

const WIDGETS_WITH_OWN_ARROW_KEYS = '[role="menu"], [role="menubar"], [role="listbox"], [role="tree"], [role="grid"], [role="tablist"], [role="radiogroup"], [role="slider"], select, [contenteditable="true"]';

export function useTranscriptViewport<T extends { id: string; role?: string }>({
  ownerId,
  threadId,
  messages,
  pinOn,
  transcriptShown = true,
  hasMore = false,
  latestVisibleIndex,
  isVisible,
}: {
  ownerId: string;
  threadId: string;
  messages: readonly T[];
  pinOn: DependencyList;
  transcriptShown?: boolean;
  hasMore?: boolean;
  latestVisibleIndex?: number;
  /** When set, windowing counts and pages over visible rows while keeping the contiguous raw slice mounted. */
  isVisible?: (message: T) => boolean;
}) {
  const { state, dispatch } = useStore();
  const scrollRef = useRef<HTMLDivElement>(null);
  const transcriptRef = useRef<HTMLDivElement>(null);
  // wraps the transcript column: it clips the column while arrivals move it, so the scroll range never includes them
  const clipRef = useRef<HTMLDivElement>(null);
  const topSentinelRef = useRef<HTMLDivElement>(null);

  // Follow breaks only on an upward user gesture: content growth flickers "at bottom" false for a frame.
  const [follow, setFollow] = useState(true);
  const followRef = useRef(true);
  const previousScrollTop = useRef(0);
  const touchY = useRef(0);

  const visibleIndices = useMemo(() => {
    if (!isVisible) return null;
    const indices: number[] = [];
    for (let i = 0; i < messages.length; i++) {
      if (isVisible(messages[i]!)) indices.push(i);
    }
    return indices;
  }, [messages, isVisible]);
  const viewportMessages = useMemo(
    () => (visibleIndices ? visibleIndices.map((index) => messages[index]!) : messages),
    [messages, visibleIndices],
  );

  const transcriptKey = `${ownerId}:${threadId}`;
  const windowSize = phoneApp() ? PHONE_TRANSCRIPT_WINDOW_SIZE : TRANSCRIPT_WINDOW_SIZE;
  const mountedRows = windowSize;
  const pageRows = windowSize * PAGE_SHARE;
  const tailStart = Math.min(
    tailWindowStart(viewportMessages.length, windowSize),
    latestVisibleIndex !== undefined && !visibleIndices ? latestVisibleIndex : Infinity,
  );
  const [transcriptWindow, setTranscriptWindow] = useState<{
    key: string;
    start: number;
    end: number | null;
  }>(() => ({
    key: transcriptKey,
    start: tailStart,
    end: null,
  }));
  const switched = transcriptWindow.key !== transcriptKey;
  const olderFrom = useRef<string | null>(null);
  const landed = olderFrom.current !== null && viewportMessages[0]?.id !== olderFrom.current
    ? viewportMessages.findIndex((message) => message.id === olderFrom.current)
    : -1;
  if (landed >= 0) olderFrom.current = null;
  const next = switched
    ? { start: tailStart, end: null }
    : follow && transcriptWindow.end === null
      ? { start: Math.min(tailStart, followWindowStart(viewportMessages, transcriptWindow.start, windowSize)), end: null }
      : landed > 0 ? olderPageWindow(transcriptWindow, landed, viewportMessages.length, pageRows, mountedRows) : transcriptWindow;
  if (switched || next.start !== transcriptWindow.start || next.end !== transcriptWindow.end) {
    setTranscriptWindow({ key: transcriptKey, ...next });
  }
  const {
    visible: visibleWindow,
    hiddenCount,
    laterCount,
    startIndex,
    endIndex,
  } = useMemo(
    () => resolveTranscriptWindow(viewportMessages, transcriptWindow.start, windowSize, transcriptWindow.end),
    [viewportMessages, transcriptWindow.start, transcriptWindow.end, windowSize],
  );
  const windowedMessages = useMemo(() => {
    if (!visibleIndices) return visibleWindow;
    if (visibleIndices.length === 0) return messages as T[];
    if (startIndex >= endIndex) return [];
    const rawStart = startIndex === 0 ? 0 : visibleIndices[startIndex - 1]! + 1;
    const rawEnd = endIndex >= visibleIndices.length ? messages.length : visibleIndices[endIndex - 1]! + 1;
    return messages.slice(rawStart, rawEnd);
  }, [messages, visibleIndices, visibleWindow, startIndex, endIndex]);
  // an observer's or a stale handler's page step reads the window as it is now, not as it was when it was made
  const shownWindow = useRef({ start: startIndex, end: endIndex, total: viewportMessages.length });
  shownWindow.current = { start: startIndex, end: endIndex, total: viewportMessages.length };

  // held from a page step until the reader is back at the latest, so rows above it that settle late (a picture, a
  // diagram, maths) never move it either
  const anchorRef = useRef<ScrollAnchor | null>(null);
  const stepPending = useRef(false);
  const lift = useRef(0);
  const fling = useRef<{ touching: boolean; timer: ReturnType<typeof setTimeout> | null }>({ touching: false, timer: null });

  const settleLift = () => {
    const el = scrollRef.current;
    if (fling.current.timer) clearTimeout(fling.current.timer);
    fling.current.timer = null;
    if (!lift.current) return;
    if (clipRef.current) clipRef.current.style.transform = "";
    if (el) {
      el.scrollTop += lift.current;
      previousScrollTop.current = el.scrollTop;
    }
    lift.current = 0;
  };
  const restLater = () => {
    if (!scrollWritesLostMidFling()) return;
    if (fling.current.timer) clearTimeout(fling.current.timer);
    fling.current.timer = setTimeout(() => {
      fling.current.timer = null;
      if (!fling.current.touching) settleLift();
    }, FLING_REST_MS);
  };
  const scrollBy = (el: HTMLElement, shift: number, from: ScrollAnchor) => {
    // rows let go above the reader can leave the list shorter than where it was scrolled, and the browser pulls the
    // scroll back to the new end before this runs
    const clamped = el.scrollTop < from.scroll && el.scrollTop >= el.scrollHeight - el.clientHeight - 1;
    if (clamped) {
      el.scrollTop = from.scroll + shift;
      previousScrollTop.current = el.scrollTop;
      return;
    }
    if (Math.abs(shift) < 0.5) return;
    const clip = clipRef.current;
    if (clip && scrollWritesLostMidFling() && (fling.current.touching || fling.current.timer)) {
      lift.current += shift;
      clip.style.transform = `translateY(${-lift.current}px)`;
      previousScrollTop.current += shift;
      return;
    }
    el.scrollTop += shift;
    previousScrollTop.current = el.scrollTop + lift.current;
  };
  const releaseAnchor = () => {
    anchorRef.current = null;
    stepPending.current = false;
    settleLift();
  };
  const releaseRef = useRef(releaseAnchor);
  releaseRef.current = releaseAnchor;
  useEffect(() => () => releaseRef.current(), []);

  const setBottomFollow = useCallback((next: boolean) => {
    followRef.current = next;
    setFollow(next);
    if (next) releaseRef.current();
  }, []);
  const holdAtReply = useCallback(() => setBottomFollow(false), [setBottomFollow]);
  const holdAnchorRow = () => {
    const el = scrollRef.current;
    const held = anchorRef.current;
    if (!el || !held || held.key !== transcriptKey) return;
    const shift = rowShift(el, held, lift.current);
    if (shift === null) return;
    scrollBy(el, shift, held);
    anchorRef.current = scrollAnchor(el, transcriptKey, held.edge, lift.current);
  };
  useBottomFollowResize(scrollRef, transcriptRef, followRef, transcriptShown ? transcriptKey : null, holdAtReply, holdAnchorRow);

  const openedAtUnread = useRef<{ key: string; at: string } | null>(null);
  useEffect(() => {
    const held = openedAtUnread.current;
    if (held?.key === transcriptKey) openedAtUnread.current = { ...held, key: "" };
    else setBottomFollow(true);
  }, [transcriptKey, setBottomFollow]);

  const appliedFocus = useRef<number | null>(null);
  useEffect(() => {
    const focus = state.focusMessage;
    if (!focus || focus.consumed || focus.threadId !== threadId || appliedFocus.current === focus.nonce) return;
    let targetIndex = viewportMessages.findIndex((message) => message.id === focus.messageId);
    if (targetIndex < 0 && visibleIndices && visibleIndices.length > 0) {
      const rawIndex = messages.findIndex((message) => message.id === focus.messageId);
      if (rawIndex >= 0) {
        const nextVisible = visibleIndices.findIndex((index) => index >= rawIndex);
        targetIndex = nextVisible >= 0 ? nextVisible : visibleIndices.length - 1;
      }
    }
    if (targetIndex < 0) return;
    appliedFocus.current = focus.nonce;
    const range = focusWindowRange(viewportMessages.length, targetIndex, windowSize);
    setBottomFollow(false);
    setTranscriptWindow({ key: transcriptKey, start: range.start, end: range.end });
  }, [threadId, messages, viewportMessages, visibleIndices, setBottomFollow, state.focusMessage, transcriptKey, windowSize]);
  useFocusMessage(threadId, messages.length > 0);

  // Shift scrollTop by the growth after commit (scroll anchoring is off here); a switch drops the capture.
  const expandingRef = useRef(false);
  // After paging forward, hold off automatic earlier-paging until the reader actually scrolls up again.
  const suppressEarlierRef = useRef(false);
  const settleSeqRef = useRef(0);

  const holdRowForPrepend = (edge: "top" | "bottom" = "top") => {
    anchorRef.current = scrollRef.current ? scrollAnchor(scrollRef.current, transcriptKey, edge, lift.current) : null;
    stepPending.current = true;
    setBottomFollow(false);
  };
  const oldestId = viewportMessages[0]?.id;
  useLayoutEffect(() => {
    const el = scrollRef.current;
    const captured = stepPending.current ? anchorRef.current : null;
    if (!captured || !el) {
      expandingRef.current = false;
      return;
    }
    stepPending.current = false;
    if (captured.key !== transcriptKey) {
      anchorRef.current = null;
      expandingRef.current = false;
      suppressEarlierRef.current = false;
      return;
    }
    scrollBy(el, anchorShift(el, captured, lift.current), captured);
    previousScrollTop.current = el.scrollTop + lift.current;
    anchorRef.current = scrollAnchor(el, transcriptKey, "top", lift.current);
    expandingRef.current = false;
    if (captured.edge === "bottom") {
      suppressEarlierRef.current = true;
      const seq = ++settleSeqRef.current;
      requestAnimationFrame(() => {
        if (settleSeqRef.current === seq) settleSeqRef.current = 0;
      });
    }
  }, [transcriptWindow.start, transcriptWindow.end, oldestId, transcriptKey]);

  // `follow` is omitted on purpose: re-arming only arms future content and never scrolls. Before paint, so an opened
  // chat's first frame is already at its newest row; a switch re-arms following here rather than a frame later.
  useLayoutEffect(() => {
    // the newest row seen is recorded after paint, so here it still names the thread that was open before
    if (seenNewest.current.key !== transcriptKey) {
      releaseAnchor();
      setBottomFollow(true);
      suppressEarlierRef.current = false;
    }
    const el = scrollRef.current;
    // a search jump into this thread places the transcript itself
    const focus = state.focusMessage;
    if (!el || !followRef.current || (focus && !focus.consumed && focus.threadId === threadId && appliedFocus.current !== focus.nonce)) return;
    el.scrollTo({ top: el.scrollHeight });
    previousScrollTop.current = el.scrollTop;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- pinOn is the caller's dependency list
  }, [transcriptKey, messages.length, ...pinOn]);

  // a chat opened with more unread than fits starts at its New line, so the first unread message is the first one read
  const divider = state.unreadDivider;
  const unreadId = divider && divider.threadId === threadId ? divider.messageId : null;
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || !unreadId || openedAtUnread.current?.at === unreadId || !followRef.current) return;
    const line = el.querySelector<HTMLElement>("[data-unread-divider]");
    if (!line) return;
    openedAtUnread.current = { key: "", at: unreadId };
    // the glass top bar draws over the list; its height is the scroller's scroll-padding-top
    const bar = Number.parseFloat(getComputedStyle(el).scrollPaddingTop) || 0;
    const top = line.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop - bar - UNREAD_LINE_GAP;
    if (top >= el.scrollHeight - el.clientHeight - BOTTOM_FOLLOW_THRESHOLD) return;
    openedAtUnread.current = { key: transcriptKey, at: unreadId };
    setBottomFollow(false);
    el.scrollTop = Math.max(0, top);
    previousScrollTop.current = el.scrollTop;
  }, [transcriptKey, unreadId, messages.length, setBottomFollow]);

  const pageTo = (next: { start: number; end: number | null }, edge: "top" | "bottom" = "top") => {
    const { start, end, total } = shownWindow.current;
    if (next.start === start && (next.end ?? total) === end) {
      expandingRef.current = false;
      return;
    }
    if (edge === "bottom") suppressEarlierRef.current = true;
    holdRowForPrepend(edge);
    setTranscriptWindow((w) => ({ ...w, ...next }));
  };
  // Which window rows (as viewport indices) are on screen now. A page step must keep them mounted: windows count rows,
  // not pixels, so with tall rows (a message full of pictures) or rows that draw nothing (folded tool steps) a step could
  // let go of the very rows the reader is looking at, and the list would jump to another part of the chat.
  const viewportIndexById = useMemo(() => {
    const byId = new Map<string, number>();
    let visible = 0;
    for (let i = 0; i < messages.length; i++) {
      const message = messages[i]!;
      const shown = !visibleIndices || isVisible!(message);
      byId.set(message.id, shown ? visible : Math.max(0, visible - 1));
      if (shown) visible++;
    }
    return byId;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- visibleIndices already tracks isVisible
  }, [messages, visibleIndices]);
  const onScreenRange = (): { first: number; last: number } | null => {
    const el = scrollRef.current;
    if (!el || typeof el.querySelectorAll !== "function") return null;
    const rect = el.getBoundingClientRect();
    let first = -1;
    let last = -1;
    for (const row of el.querySelectorAll<HTMLElement>("[data-mid]")) {
      const box = rowBox(row);
      if (!box || box.bottom <= rect.top || box.top >= rect.bottom) continue;
      const index = row.dataset.mid ? viewportIndexById.get(row.dataset.mid) : undefined;
      if (index === undefined) continue;
      if (first < 0 || index < first) first = index;
      if (index > last) last = index;
    }
    return first < 0 ? null : { first, last };
  };
  const pageEarlier = (keepOnScreen = false) => {
    const { start, end, total } = shownWindow.current;
    const next = boundedWindow({ start: expandWindowStart(start, pageRows), end: end >= total ? null : end }, total, mountedRows);
    const seen = keepOnScreen ? onScreenRange() : null;
    if (seen && next.end !== null && next.end <= seen.last) next.end = seen.last + 1 >= total ? null : seen.last + 1;
    pageTo(next, "top");
  };
  const pageLater = (keepOnScreen = false) => {
    const { start, end, total } = shownWindow.current;
    const next = laterWindow({ start, end }, total, pageRows, mountedRows);
    const seen = keepOnScreen ? onScreenRange() : null;
    if (seen && next.start > seen.first) next.start = seen.first;
    pageTo(next, "bottom");
  };
  const showEarlier = () => pageEarlier();
  const showLater = () => pageLater();
  const olderPending = Boolean(state.loadingOlder[threadId]);
  const loadOlder = () => {
    holdRowForPrepend("top");
    olderFrom.current = viewportMessages[0]?.id ?? null;
    dispatch({ type: "loadOlderMessages", threadId });
  };

  useEffect(() => {
    if (!olderPending) expandingRef.current = false;
  }, [olderPending]);

  const triggerAutoEarlier = useCallback(() => {
    if (expandingRef.current) return;
    if (hiddenCount > 0) {
      expandingRef.current = true;
      // scrolling up into the top of the window: the rows on screen stay, so the list never jumps elsewhere
      pageEarlier(true);
    } else if (hasMore && !olderPending) {
      expandingRef.current = true;
      loadOlder();
    }
  }, [hiddenCount, startIndex, hasMore, olderPending, threadId, dispatch, transcriptKey, viewportMessages, pageRows, mountedRows]);

  const triggerAutoLater = () => {
    if (expandingRef.current || laterCount === 0) return;
    expandingRef.current = true;
    pageLater(true);
  };
  const nearWindowEnd = (el: HTMLElement) => el.scrollHeight - el.scrollTop - el.clientHeight <= AUTO_EXPAND_TOP_THRESHOLD;

  useEffect(() => {
    const sentinel = topSentinelRef.current;
    const root = scrollRef.current;
    if (!sentinel || !root || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (entry?.isIntersecting && !followRef.current && !suppressEarlierRef.current) {
          triggerAutoEarlier();
        }
      },
      { root, rootMargin: "250px 0px 0px 0px" },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [triggerAutoEarlier]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLInputElement;
      const ownKeys = typeof (e.target as Element | null)?.closest === "function" &&
        Boolean((e.target as Element).closest(WIDGETS_WITH_OWN_ARROW_KEYS));
      if (ownKeys || !canScroll()) return;
      if (e.key === "PageUp" || ((e.key === "Home" || e.key === "ArrowUp") && !typing)) {
        suppressEarlierRef.current = false;
        setBottomFollow(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setBottomFollow]);

  const canScroll = () => {
    const el = scrollRef.current;
    return Boolean(el && el.scrollHeight - el.clientHeight >= 1);
  };
  // Rows that draw nothing (hidden tool steps) can leave a window too short to scroll while earlier ones exist.
  const canScrollUp = () => canScroll() || hiddenCount > 0 || Boolean(hasMore);
  const atEnd = () => {
    const el = scrollRef.current;
    return !el || el.scrollHeight - el.scrollTop - el.clientHeight < BOTTOM_FOLLOW_THRESHOLD;
  };
  const jumpSeqRef = useRef(0);
  const jumpToLatest = () => {
    const seq = ++jumpSeqRef.current;
    suppressEarlierRef.current = false;
    setBottomFollow(true);
    setTranscriptWindow({ key: transcriptKey, start: tailStart, end: null });
    requestAnimationFrame(() => {
      const el = scrollRef.current;
      if (!el) {
        if (jumpSeqRef.current === seq) jumpSeqRef.current = 0;
        return;
      }
      const smooth = !reducedMotion();
      // from far up the list cuts to one screen above the end and eases the rest, so it never scrolls through everything
      // in between
      const end = el.scrollHeight - el.clientHeight;
      if (smooth && end - el.scrollTop > el.clientHeight) el.scrollTop = end - el.clientHeight;
      previousScrollTop.current = el.scrollTop;
      el.scrollTo({ top: el.scrollHeight, behavior: smooth ? "smooth" : "auto" });
      if (jumpSeqRef.current === seq) jumpSeqRef.current = 0;
    });
  };

  // the person's own new message brings the transcript back to the latest, however far up or windowed it was
  const newest = messages.at(-1);
  const seenNewest = useRef({ key: transcriptKey, id: newest?.id });
  const latestJump = useRef(jumpToLatest);
  latestJump.current = jumpToLatest;
  const windowed = transcriptWindow.end !== null;
  useEffect(() => {
    const seen = seenNewest.current;
    seenNewest.current = { key: transcriptKey, id: newest?.id };
    if (seen.key !== transcriptKey || seen.id === newest?.id || newest?.role !== "user") return;
    if (!followRef.current || windowed) latestJump.current();
  }, [transcriptKey, newest?.id, newest?.role, windowed]);

  const scrollHandlers = {
    onPointerDown: (e: PointerEvent<HTMLDivElement>) => {
      // Grabbing the scrollbar is a scroll gesture: its lane lies past clientWidth.
      const el = scrollRef.current;
      if (el && e.target === el && e.nativeEvent.offsetX >= el.clientWidth) setBottomFollow(false);
    },
    onWheel: (e: WheelEvent<HTMLDivElement>) => {
      if (e.deltaY < 0 && canScrollUp()) {
        suppressEarlierRef.current = false;
        setBottomFollow(false);
        const el = scrollRef.current;
        if (el && el.scrollTop + lift.current <= AUTO_EXPAND_TOP_THRESHOLD) {
          triggerAutoEarlier();
        }
      } else if (laterCount > 0) {
        const el = scrollRef.current;
        if (e.deltaY > 0 && el && nearWindowEnd(el)) triggerAutoLater();
      } else if (atEnd()) {
        setBottomFollow(true);
      }
    },
    onTouchStart: (e: TouchEvent<HTMLDivElement>) => {
      touchY.current = e.touches[0]?.clientY ?? 0;
      fling.current.touching = true;
    },
    onTouchEnd: () => {
      fling.current.touching = false;
      restLater();
    },
    onTouchCancel: () => {
      fling.current.touching = false;
      restLater();
    },
    onTouchMove: (e: TouchEvent<HTMLDivElement>) => {
      const y = e.touches[0]?.clientY ?? 0;
      if (y > touchY.current + 4 && canScrollUp()) {
        suppressEarlierRef.current = false;
        setBottomFollow(false);
        const el = scrollRef.current;
        if (el && el.scrollTop + lift.current <= AUTO_EXPAND_TOP_THRESHOLD) {
          triggerAutoEarlier();
        }
      } else if (laterCount > 0 && y < touchY.current - 4) {
        const el = scrollRef.current;
        if (el && nearWindowEnd(el)) triggerAutoLater();
      } else if (laterCount === 0 && atEnd()) {
        setBottomFollow(true);
      }
    },
    onScroll: () => {
      const el = scrollRef.current;
      if (!el) return;
      // where the reader is: the content is drawn `lift` px further on than the scroll says
      const scrollTop = el.scrollTop + lift.current;
      const previousTop = previousScrollTop.current;
      restLater();
      const held = anchorRef.current;
      if (held && !followRef.current) anchorRef.current = scrollAnchor(el, transcriptKey, stepPending.current ? held.edge : "top", lift.current);
      const resume = laterCount === 0 && shouldResumeBottomFollow({
        following: followRef.current,
        previousScrollTop: previousScrollTop.current,
        scrollTop,
        distanceFromBottom: el.scrollHeight - scrollTop - el.clientHeight,
      });
      previousScrollTop.current = scrollTop;
      if (scrollTop > AUTO_EXPAND_TOP_THRESHOLD && settleSeqRef.current === 0) suppressEarlierRef.current = false;
      // a jump up by more than a screen with no finger or wheel on the list: iOS's tap on the status bar, VoiceOver
      if (jumpSeqRef.current === 0 && followRef.current && scrollTop < previousTop && el.scrollHeight - scrollTop - el.clientHeight > el.clientHeight) setBottomFollow(false);
      if (resume) {
        setBottomFollow(true);
      } else if (!followRef.current && settleSeqRef.current === 0 && scrollTop < previousTop && scrollTop <= AUTO_EXPAND_TOP_THRESHOLD) {
        suppressEarlierRef.current = false;
        triggerAutoEarlier();
      } else if (laterCount > 0 && scrollTop > previousTop && nearWindowEnd(el)) {
        triggerAutoLater();
      }
    },
  };

  useArrivalFlow({ scrollRef, clipRef, columnRef: transcriptRef, transcriptKey, following: follow, onHold: holdAtReply });

  return {
    scrollRef,
    clipRef,
    transcriptRef,
    topSentinelRef,
    transcriptKey,
    following: follow,
    windowedMessages,
    hiddenCount,
    laterCount,
    olderPending,
    hasEarlier: hiddenCount > 0 || Boolean(hasMore),
    showEarlier,
    showLater,
    loadOlder,
    jumpToLatest,
    scrollHandlers,
  };
}
