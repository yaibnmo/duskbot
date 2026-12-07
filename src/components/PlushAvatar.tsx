import { useEffect, useRef } from "react";
import { createComponent, createRoot, createSignal } from "solid-js";
import { render } from "@solidjs/web";
import { PlushBot } from "@norbert_bodziony/bloub/plush";
import type { MausState } from "@/lib/mascot";
import type { PlushShapeId } from "@/lib/perso-look";

/** The plush avatar from OpenBot (the MIT "bloub" library, a SolidJS component), mounted once inside React: later
 * changes of shape, colour, size or state go through Solid signals, so the plush morphs instead of starting over. */

export type PlushState = "idle" | "wink" | "wide" | "thinking" | "notify" | "asleep" | "failed";

const BUSY: ReadonlySet<string> = new Set(["thinking", "working", "loading", "progress", "writing", "humming", "orbit", "radar", "spawning", "waking"]);
const LOOKING: ReadonlySet<string> = new Set(["searching", "curious", "surprised", "listening", "receiving", "uploading", "sending", "dictating", "suspicious", "dragging"]);
const ASLEEP: ReadonlySet<string> = new Set(["sleeping", "drowsy", "powering-down", "bored"]);
const FAILED: ReadonlySet<string> = new Set(["sad", "angry", "scared", "confused"]);
const PLEASED: ReadonlySet<string> = new Set(["happy", "proud", "celebrate", "laughing", "excited", "playful", "shy", "bouncing"]);
const CALLING: ReadonlySet<string> = new Set(["notifying", "alerting"]);

export function plushStateFor(state: MausState | undefined, faces: boolean): PlushState {
  if (!state || !faces) return "idle";
  if (BUSY.has(state)) return "thinking";
  if (LOOKING.has(state)) return "wide";
  if (ASLEEP.has(state)) return "asleep";
  if (FAILED.has(state)) return "failed";
  if (PLEASED.has(state)) return "wink";
  if (CALLING.has(state)) return "notify";
  return "idle";
}

type Props = { shape: PlushShapeId; color: string; size: number; state: PlushState; label?: string };

export function PlushAvatar({ shape, color, size, state, label }: Props) {
  const host = useRef<HTMLSpanElement>(null);
  const setters = useRef<{ shape: (v: PlushShapeId) => void; color: (v: string) => void; size: (v: number) => void; state: (v: PlushState) => void } | null>(null);
  const initial = useRef({ shape, color, size, state });

  useEffect(() => {
    const element = host.current;
    if (!element) return;
    let dispose: (() => void) | undefined;
    let disposeRoot: (() => void) | undefined;
    try {
      createRoot((rootDispose) => {
        disposeRoot = rootDispose;
        const [getShape, setShape] = createSignal<PlushShapeId>(initial.current.shape);
        const [getColor, setColor] = createSignal(initial.current.color);
        const [getSize, setSize] = createSignal(initial.current.size);
        const [getState, setState] = createSignal<PlushState>(initial.current.state);
        setters.current = { shape: setShape, color: setColor, size: setSize, state: setState };
        dispose = render(() => createComponent(PlushBot, {
          get shape() { return getShape(); },
          get color() { return getColor(); },
          get size() { return getSize(); },
          get state() { return getState(); },
          get eyeScale() { return getSize() < 48 ? 1.25 : 1; },
          autoPause: true,
        }), element);
      });
    } catch {
      // a plush that cannot draw leaves its box empty rather than breaking the row
    }
    return () => {
      setters.current = null;
      dispose?.();
      disposeRoot?.();
    };
  }, []);

  useEffect(() => { setters.current?.shape(shape); }, [shape]);
  useEffect(() => { setters.current?.color(color); }, [color]);
  useEffect(() => { setters.current?.size(size); }, [size]);
  useEffect(() => { setters.current?.state(state); }, [state]);

  return (
    <span
      ref={host}
      role="img"
      aria-label={label}
      data-plush-avatar={state}
      className="relative inline-flex shrink-0 items-center justify-center"
      style={{ width: size, height: size }}
    />
  );
}
