/**
 * Live co-editor for a note shared with the caller (Editor role, flag `aura-flag-live-collab`).
 * Edits go to the collab room only; the server writes them back to the owner's note
 * (server/collab/writeback.ts). Lazy-loaded so TipTap/Yjs stay out of the sidebar chunk.
 */
import { useEffect, useMemo, useRef } from "react";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Link from "@tiptap/extension-link";
import Image from "@tiptap/extension-image";
import { TaskList } from "@tiptap/extension-task-list";
import { TaskItem } from "@tiptap/extension-task-item";
import { Table, TableRow, TableCell, TableHeader } from "@tiptap/extension-table";
import type * as Y from "yjs";
import { colorForUser, displayName } from "../../collab/presence";
import { getCollabExtensions, seedFromMarkdown, type CollabProvider } from "./collab";
import "../editor/editor.css";
import "./sharing.css";

const attr = (key: string, name: string) => ({
  default: null as string | null,
  parseHTML: (el: HTMLElement) => el.getAttribute(name),
  renderHTML: (a: Record<string, unknown>) => (a[key] ? { [name]: String(a[key]) } : {}),
});
/** Same wikilink attrs as src/editor/AuraEditor.tsx so [[links]] survive collaborative edits. */
const WikiLink = Link.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      dataWikilink: attr("dataWikilink", "data-wikilink"),
      dataEmbed: attr("dataEmbed", "data-embed"),
      dataHeading: attr("dataHeading", "data-heading"),
      dataAlias: attr("dataAlias", "data-alias"),
    };
  },
}).configure({ openOnClick: false, autolink: true, protocols: ["mailto", "tel"] });

export const baseExtensions = () => [
  StarterKit.configure({ link: false, undoRedo: false }),
  WikiLink,
  Image.configure({ inline: false, allowBase64: true }),
  TaskList,
  TaskItem.configure({ nested: true }),
  Table.configure({ resizable: false }),
  TableRow, TableHeader, TableCell,
];

export interface LiveSharedEditorProps {
  ydoc: Y.Doc;
  provider: CollabProvider;
  /** Stored Markdown, used once to seed a room that has never held content. */
  initialMarkdown: string;
  editable: boolean;
  user: { email: string; name?: string | null };
}

export default function LiveSharedEditor({ ydoc, provider, initialMarkdown, editable, user }: LiveSharedEditorProps) {
  const base = useMemo(baseExtensions, []);
  const seeded = useRef(false);
  const editor = useEditor(
    {
      extensions: [
        ...base,
        ...getCollabExtensions(ydoc, provider, { name: displayName(user.email, user.name), color: colorForUser(user.email.toLowerCase()) }),
      ],
      editable,
      editorProps: { attributes: { class: "aura-editor prose max-w-none focus:outline-none", "aria-label": "Shared note body" } },
    },
    [ydoc, provider],
  );

  useEffect(() => { editor?.setEditable(editable); }, [editor, editable]);

  // Seed an empty room after the first server sync (editors only; deterministic, so concurrent seeds dedupe).
  useEffect(() => {
    if (!editable || seeded.current) return;
    let alive = true;
    provider.whenSynced.then(() => {
      if (!alive || seeded.current) return;
      seeded.current = true;
      try { seedFromMarkdown(ydoc, initialMarkdown, base); } catch { /* too large or unparsable: start empty */ }
    }, () => undefined);
    return () => { alive = false; };
  }, [editable, provider, ydoc, initialMarkdown, base]);

  return (
    <div className="aura-note-editor" data-readonly={editable ? "false" : "true"}>
      <EditorContent editor={editor} />
    </div>
  );
}
