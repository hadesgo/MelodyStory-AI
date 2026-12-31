import { useEffect, useRef } from "react";

/** Opens a native modal dialog and supplies the pre-closedby light-dismiss fallback. */
export function useNativeDialog() {
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    dialog.setAttribute("closedby", "any");
    if (!dialog.open) dialog.showModal();
    dialog.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    if ("closedBy" in HTMLDialogElement.prototype) return;

    let pressedOutside = false;
    const outside = (event: PointerEvent) => {
      const bounds = dialog.getBoundingClientRect();
      return event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom;
    };
    const onPointerDown = (event: PointerEvent) => { pressedOutside = outside(event); };
    const onPointerUp = (event: PointerEvent) => {
      if (pressedOutside && outside(event)) dialog.close();
      pressedOutside = false;
    };
    dialog.addEventListener("pointerdown", onPointerDown);
    dialog.addEventListener("pointerup", onPointerUp);
    return () => {
      dialog.removeEventListener("pointerdown", onPointerDown);
      dialog.removeEventListener("pointerup", onPointerUp);
    };
  }, []);

  function close() {
    dialogRef.current?.close();
  }

  return { dialogRef, close };
}
