/**
 * TipTap attachments: image and file-chip nodes for `/api/attachments/<id>` references, plus paste / drop upload.
 *
 *   Markdown                                   editor node
 *   ![photo.png](/api/attachments/att_...)     attachmentImage (block atom; image loaded with auth as an object URL)
 *   [report.pdf](/api/attachments/att_...)     attachmentFile  (inline atom chip; double-click downloads)
 *
 * Both parse with a higher priority than Image / Link, so attachment references become these nodes and every other
 * <img> / <a> keeps its usual extension. renderHTML emits the canonical relative URL, so htmlToMarkdown writes the same
 * Markdown back (round trip is lossless). Uploads go through src/features/attachments/client (progress, retry).
 *
 * Registration (AuraEditor.tsx extensions list):
 *   Attachment.configure({ getNoteId: () => cb.current.noteId, onError: (m) => cb.current.onAttachmentError?.(m) }),
 */
import { Extension, Node, type Editor } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { uploadAttachment, type UploadOptions, type UploadedAttachment } from "../../features/attachments/client";
import { createFileChipElement, loadAttachmentImage } from "../../features/attachments/hydrate";
import { downloadAttachment } from "../../features/attachments/client";
import { filesFromDataTransfer } from "../../features/attachments/paste";
import { attachmentUrl, parseAttachmentRef } from "../../features/attachments/refs";

export interface AttachmentOptions {
  /** The note uploads are linked to (read at upload time). */
  getNoteId: () => string | undefined;
  /** Upload implementation (default: uploadAttachment). */
  upload: (file: File, opts: UploadOptions) => Promise<UploadedAttachment>;
  onError?: (message: string) => void;
  onProgress?: (name: string, fraction: number) => void;
  /** Handle pasted / dropped files. Default true. */
  pasteDrop: boolean;
}

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    attachment: {
      /** Inserts an uploaded attachment (image node or file chip) at the selection. */
      insertAttachment: (a: Pick<UploadedAttachment, "id" | "name" | "contentType">) => ReturnType;
    };
  }
}

export const AttachmentImage = Node.create({
  name: "attachmentImage",
  group: "block",
  atom: true,
  draggable: true,
  selectable: true,
  addAttributes() {
    return { id: { default: null }, alt: { default: "" }, title: { default: null } };
  },
  parseHTML() {
    return [{
      tag: "img[src]",
      priority: 100,
      getAttrs: (el) => {
        const id = parseAttachmentRef((el as HTMLElement).getAttribute("src"));
        return id ? { id, alt: (el as HTMLElement).getAttribute("alt") ?? "", title: (el as HTMLElement).getAttribute("title") } : false;
      },
    }];
  },
  renderHTML({ node }) {
    return ["img", { src: attachmentUrl(String(node.attrs.id)), alt: node.attrs.alt || "", ...(node.attrs.title ? { title: node.attrs.title } : {}) }];
  },
  addNodeView() {
    return ({ node }) => {
      const dom = document.createElement("figure");
      dom.className = "aura-attachment-image my-2";
      dom.setAttribute("data-attachment", "image");
      const img = document.createElement("img");
      img.alt = node.attrs.alt || "";
      img.className = "max-w-full rounded-md border border-line";
      img.draggable = false;
      dom.appendChild(img);
      let id = String(node.attrs.id);
      let cancel = loadAttachmentImage(img, id, () => {
        img.replaceWith(Object.assign(document.createElement("span"), {
          className: "inline-flex rounded-md border border-line bg-panel px-2 py-1 text-[12px] text-fg-muted",
          textContent: `Image not available${img.alt ? `: ${img.alt}` : ""}`,
        }));
      });
      return {
        dom,
        update(n) {
          if (n.type.name !== "attachmentImage") return false;
          if (String(n.attrs.id) !== id) {
            cancel();
            id = String(n.attrs.id);
            cancel = loadAttachmentImage(img, id);
          }
          img.alt = n.attrs.alt || "";
          return true;
        },
        destroy: () => cancel(),
      };
    };
  },
});

export const AttachmentFile = Node.create({
  name: "attachmentFile",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,
  draggable: true,
  addAttributes() {
    return { id: { default: null }, name: { default: "attachment" } };
  },
  parseHTML() {
    return [{
      tag: "a[href]",
      priority: 100,
      getAttrs: (el) => {
        const id = parseAttachmentRef((el as HTMLElement).getAttribute("href"));
        return id ? { id, name: (el as HTMLElement).textContent?.trim() || "attachment" } : false;
      },
    }];
  },
  renderHTML({ node }) {
    return ["a", { href: attachmentUrl(String(node.attrs.id)), "data-attachment": "file" }, String(node.attrs.name || "attachment")];
  },
  renderText({ node }) {
    return String(node.attrs.name || "attachment");
  },
  addNodeView() {
    return ({ node }) => {
      const dom = createFileChipElement(String(node.attrs.id), String(node.attrs.name), { interactive: false });
      dom.setAttribute("contenteditable", "false");
      dom.addEventListener("dblclick", (e) => {
        e.preventDefault();
        void downloadAttachment(String(node.attrs.id), String(node.attrs.name));
      });
      return { dom, update: (n) => n.type.name === "attachmentFile" && n.attrs.id === node.attrs.id };
    };
  },
});

const contentFor = (a: Pick<UploadedAttachment, "id" | "name" | "contentType">) =>
  a.contentType.startsWith("image/")
    ? { type: "attachmentImage", attrs: { id: a.id, alt: a.name } }
    : { type: "attachmentFile", attrs: { id: a.id, name: a.name } };

/** Uploads files and inserts them at `pos` (mapped forward if the document changed meanwhile). */
export async function uploadAndInsert(editor: Editor, files: File[], pos: number, o: AttachmentOptions): Promise<void> {
  let at = pos;
  for (const f of files) {
    try {
      const a = await o.upload(f, { name: f.name, noteId: o.getNoteId(), onProgress: (x) => o.onProgress?.(f.name, x) });
      if (editor.isDestroyed) return;
      at = Math.min(at, editor.state.doc.content.size);
      editor.chain().insertContentAt(at, contentFor(a)).run();
      at = editor.state.selection.to;
    } catch (e) {
      o.onError?.(`${f.name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}

export const Attachment = Extension.create<AttachmentOptions>({
  name: "attachment",
  addOptions() {
    return { getNoteId: () => undefined, upload: uploadAttachment, onError: undefined, onProgress: undefined, pasteDrop: true };
  },
  addExtensions() {
    return [AttachmentImage, AttachmentFile];
  },
  addCommands() {
    return {
      insertAttachment: (a) => ({ commands }) => commands.insertContent(contentFor(a)),
    };
  },
  addProseMirrorPlugins() {
    if (!this.options.pasteDrop) return [];
    const editor = this.editor;
    const o = this.options;
    const editable = (view: EditorView) => view.editable;
    return [new Plugin({
      key: new PluginKey("auraAttachmentPasteDrop"),
      props: {
        handlePaste(view, event) {
          if (!editable(view)) return false;
          const files = filesFromDataTransfer(event.clipboardData);
          if (!files.length) return false;
          event.preventDefault();
          void uploadAndInsert(editor, files, view.state.selection.from, o);
          return true;
        },
        handleDrop(view, event, _slice, moved) {
          if (moved || !editable(view)) return false;
          const files = filesFromDataTransfer(event.dataTransfer);
          if (!files.length) return false;
          event.preventDefault();
          const coords = view.posAtCoords({ left: event.clientX, top: event.clientY });
          void uploadAndInsert(editor, files, coords?.pos ?? view.state.selection.from, o);
          return true;
        },
      },
    })];
  },
});

export default Attachment;
