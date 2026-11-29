# Handoff: editor completeness

## Done (owned files)
- TipTap is the default editor. `seedDefaultFlags()` (src/features/editor/editorPrefs.ts, called once at EditorArea module load) writes `aura-flag-tiptap-editor=true` only when the key was never set. The Settings switch reads the same key. An explicit "false" is never overridden.
- TipTap parity: slash menu (headings 1-3, bulleted, numbered, checklist, table, code block, quote, divider, image, link to note), find/replace (a ProseMirror decoration plugin; match case, whole word, next/prev, replace, replace all, all undoable), and a toolbar that runs TipTap commands and shows the active state. Shortcuts: StarterKit defaults plus Mod-K for links, Ctrl/Cmd+F for find and Ctrl/Cmd+H for replace (these two only while focus is in the editor pane).
- Underline is disabled in TipTap because Markdown cannot store it.
- Fixed: the global Ctrl+Z handler no longer double-applies on top of TipTap history, and it no longer fires inside the title or tag inputs.
- Edit / Split / Preview modes, saved per device under `aura-editor-view-mode`. Split shows the panes side by side on desktop (keyboard-resizable divider, scroll sync) and as a Write/Preview toggle on phones.
- Share button opens `ShareDialog`. Live collab runs through `useNoteCollab`, `getCollabExtensions` and `seedFromMarkdown`. Status and peer count show in the status bar. Both modules load through `import.meta.glob`, so the editor still builds without them.
- Images: the ImgBB upload (it needed a third-party API key) is gone. Images are now embedded as data URLs, capped at 1 MiB because the `/api/v2/notes` body limit is 2 MB. Only PNG, JPEG, GIF, WebP and AVIF are accepted, matching the sanitiser. An Alert explains any refusal. Insertion works by dialog, drop or paste.
- Version history: you pick a snapshot, see its text and a change summary, then restore it explicitly.

## Lead to-dos
1. `src/features/flags.ts`: add per-flag defaults so `readFlag` can default the TipTap flag to ON without the storage seed. Optional.
2. Promote to `src/ui` if wanted: `FindReplaceBar`, `LinkPopover`.
3. In collab mode, a version restore also calls `setContent` on the shared doc. Check with two live clients.
4. A blob store would replace data-URL images. `insertImage` in EditorArea is the single place to change.
5. The dev server at :3000 was down at the end of this work, so there was no browser check.
