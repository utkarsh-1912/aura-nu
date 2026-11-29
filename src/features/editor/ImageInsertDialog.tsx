/**
 * Insert an image into the note. There is no file storage service yet, so an image from this device is
 * embedded in the note itself as a data URL (size-capped, see editorPrefs.MAX_IMAGE_BYTES). Nothing is
 * uploaded anywhere; the dialog says so.
 */
import React, { useEffect, useRef, useState } from "react";
import { ImagePlus, Link as LinkIcon } from "lucide-react";
import { Alert, Button, Dialog, Field, Input, Segmented } from "../../ui";
import {
  ACCEPTED_IMAGE_TYPES, MAX_IMAGE_BYTES, altFromFileName, checkImageFile, formatBytes, imageMarkdown,
  isInsertableImageUrl, readFileAsDataUrl,
} from "./editorPrefs";

export interface InsertImage { src: string; alt: string; markdown: string }

export default function ImageInsertDialog({ open, onClose, onInsert }: { open: boolean; onClose: () => void; onInsert: (img: InsertImage) => void }) {
  const [tab, setTab] = useState<"device" | "link">("device");
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string>("");
  const [url, setUrl] = useState("");
  const [alt, setAlt] = useState("");
  const [error, setError] = useState<{ title: string; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) return;
    setFile(null); setPreview(""); setUrl(""); setAlt(""); setError(null); setBusy(false); setTab("device");
  }, [open]);

  const pickFile = async (f: File | undefined) => {
    setError(null);
    setFile(null);
    setPreview("");
    if (!f) return;
    const check = checkImageFile(f);
    if (!check.ok) {
      setError({ title: check.reason === "size" ? "Image is too large" : "Unsupported file", text: check.message ?? "" });
      return;
    }
    setBusy(true);
    try {
      const data = await readFileAsDataUrl(f);
      setFile(f);
      setPreview(data);
      if (!alt) setAlt(altFromFileName(f.name));
    } catch {
      setError({ title: "Could not read the file", text: "Try choosing the image again." });
    } finally {
      setBusy(false);
    }
  };

  const canInsert = tab === "device" ? !!preview : isInsertableImageUrl(url);
  const insert = () => {
    if (!canInsert) {
      if (tab === "link") setError({ title: "Enter a valid link", text: "Use a full address starting with https://." });
      return;
    }
    const src = tab === "device" ? preview : url.trim();
    const a = alt.trim() || (file ? altFromFileName(file.name) : "Image");
    onInsert({ src, alt: a, markdown: imageMarkdown(src, a) });
    onClose();
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Insert image"
      description={tab === "device"
        ? `Embedded in the note on this device and synced with it. Up to ${formatBytes(MAX_IMAGE_BYTES)}; there is no separate file storage yet.`
        : "The image is loaded from its address each time the note is opened."}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={insert} disabled={!canInsert || busy} loading={busy}>Insert image</Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <Segmented
          size="sm"
          value={tab}
          onChange={(v) => { setTab(v); setError(null); }}
          items={[{ id: "device", label: "From this device", icon: <ImagePlus size={12} /> }, { id: "link", label: "From a link", icon: <LinkIcon size={12} /> }]}
        />
        {error && <Alert tone={error.title === "Image is too large" ? "warning" : "danger"} title={error.title}>{error.text}</Alert>}
        {tab === "device" ? (
          <div className="flex flex-col gap-2">
            <input
              ref={fileRef}
              type="file"
              accept={ACCEPTED_IMAGE_TYPES.join(",")}
              className="sr-only"
              aria-label="Choose an image"
              onChange={(e) => void pickFile(e.target.files?.[0])}
            />
            <Button variant="secondary" leadingIcon={<ImagePlus size={14} />} onClick={() => fileRef.current?.click()}>
              {file ? "Choose a different image" : "Choose an image"}
            </Button>
            <p className="text-[12px] text-fg-muted">PNG, JPEG, GIF, WebP or AVIF. You can also drop or paste an image into the editor.</p>
            {preview && (
              <div className="flex items-center gap-3 rounded-md border border-line p-2">
                <img src={preview} alt="" className="h-14 w-14 shrink-0 rounded object-cover" />
                <div className="min-w-0 text-[12px]">
                  <div className="truncate font-medium text-fg">{file?.name}</div>
                  <div className="text-fg-muted tabular-nums">{file ? formatBytes(file.size) : ""}</div>
                </div>
              </div>
            )}
          </div>
        ) : (
          <Field label="Image address">
            {(f) => <Input {...f} value={url} onChange={(e) => { setUrl(e.target.value); setError(null); }} placeholder="https://" inputMode="url" onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); insert(); } }} />}
          </Field>
        )}
        <Field label="Description" hint="Read by screen readers and shown if the image cannot load.">
          {(f) => <Input {...f} value={alt} onChange={(e) => setAlt(e.target.value)} placeholder="What the image shows" />}
        </Field>
      </div>
    </Dialog>
  );
}
