import { useLayoutEffect, useRef, type RefObject } from "react";

import { passFocusOn } from "@/lib/pass-focus-on";

/**
 * For a button that can leave the page while it has the focus: `target` gets
 * the focus then. Returns the ref for the button, which must come and go
 * together with the component that calls this.
 */
export function useFocusWhenGone(target: RefObject<HTMLElement | null>) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const button = buttonRef.current;
    if (button === null) return;
    const next = () => (button.isConnected ? null : target.current);
    // The cleanup runs just before the button leaves the page.
    return () => {
      if (document.activeElement === button) passFocusOn(next);
    };
  }, [target]);
  return buttonRef;
}
