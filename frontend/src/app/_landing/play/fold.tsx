import {
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import { flushSync } from "react-dom";

/** Opens a box further down on the page and brings it up, for a button that leads to it. */
export function openBox(box: HTMLDetailsElement | null): void {
  if (!box) return;
  box.open = true;
  box.scrollIntoView({ block: "start", behavior: "instant" });
  box.querySelector("summary")?.focus({ preventScroll: true });
}

export interface FoldHandle {
  /** Opens it and goes there. */
  show: () => void;
}
/** Closed at first; what is in it is worked out when somebody opens it. */
export function Fold({
  title,
  children,
  ref,
}: {
  title: string;
  children: () => ReactNode;
  ref?: Ref<FoldHandle>;
}) {
  const [wasOpened, setOpened] = useState(false);
  const box = useRef<HTMLDetailsElement>(null);
  // Somebody can open it before the page's script is there, and nothing tells the script then.
  useEffect(() => {
    if (box.current?.open) setOpened(true);
  }, []);
  useImperativeHandle(ref, () => ({
    show() {
      // With its content the page is long enough to bring it all the way up.
      flushSync(() => setOpened(true));
      openBox(box.current);
    },
  }));
  return (
    <details ref={box} onToggle={() => setOpened(true)}>
      <summary>{title}</summary>
      {wasOpened ? children() : null}
    </details>
  );
}
