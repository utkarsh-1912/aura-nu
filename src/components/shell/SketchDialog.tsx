import React, { useEffect, useRef, useState } from "react";
import { Redo2, Undo2 } from "lucide-react";
import { Button, Dialog, IconButton } from "../../ui";
import { InkCanvas, type InkCanvasHandle } from "../../capture/ink";

/** Sketch capture built on the shared InkCanvas (pressure, palm rejection, undo). Saves as an SVG image. */
export default function SketchDialog({
  open,
  onClose,
  onSave,
}: {
  open: boolean;
  onClose: () => void;
  /** Receives a data: URL of the SVG drawing. */
  onSave: (svgDataUrl: string) => void;
}) {
  const ink = useRef<InkCanvasHandle>(null);
  const [state, setState] = useState({ canUndo: false, canRedo: false, empty: true });
  const [color, setColor] = useState("#000000");
  const wrap = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(360);

  useEffect(() => {
    if (!open) return;
    // Ink uses the current text color so sketches read in both light and dark.
    setColor(getComputedStyle(document.body).color || "#000000");
    setState({ canUndo: false, canRedo: false, empty: true });
    const el = wrap.current;
    if (el) setWidth(Math.max(240, Math.floor(el.clientWidth)));
  }, [open]);

  const save = () => {
    const svg = ink.current?.toSvg({ crop: true });
    if (!svg || state.empty) return;
    onSave(`data:image/svg+xml;utf8,${encodeURIComponent(svg)}`);
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Sketch"
      description="Draw with a mouse, finger or stylus. The sketch is added to the open note as an image."
      size="md"
      footer={
        <>
          <Button variant="ghost" onClick={() => ink.current?.clear()} disabled={state.empty}>
            Clear
          </Button>
          <Button variant="primary" onClick={save} disabled={state.empty}>
            Insert sketch
          </Button>
        </>
      }
    >
      <div ref={wrap} className="flex flex-col gap-2">
        <div className="flex items-center gap-1">
          <IconButton label="Undo stroke" size="sm" disabled={!state.canUndo} onClick={() => ink.current?.undo()}>
            <Undo2 size={14} />
          </IconButton>
          <IconButton label="Redo stroke" size="sm" disabled={!state.canRedo} onClick={() => ink.current?.redo()}>
            <Redo2 size={14} />
          </IconButton>
        </div>
        {open && (
          <InkCanvas
            ref={ink}
            width={width}
            height={240}
            color={color}
            size={3}
            className="h-[240px] w-full cursor-crosshair touch-none rounded-md border border-line-strong bg-panel"
            onChange={(doc, s) => setState({ ...s, empty: doc.strokes.length === 0 })}
          />
        )}
      </div>
    </Dialog>
  );
}
