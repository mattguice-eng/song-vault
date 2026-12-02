import React, { useEffect } from 'react'
import { useEditor, EditorContent, useEditorState } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import Collaboration from '@tiptap/extension-collaboration'
import CollaborationCaret from '@tiptap/extension-collaboration-caret'
import type { RoomSyncConnection } from '../../lib/room/sync'

interface Props {
  conn: RoomSyncConnection
  user: { name: string; color: string }
}

/** Shared lyrics / notes editor: Tiptap bound to the room's Yjs document (field "lyrics"). */
export default function RoomEditor({ conn, user }: Props) {
  const editor = useEditor({
    immediatelyRender: false,
    extensions: [
      // Undo/redo comes from the Collaboration extension (per-user undo), not StarterKit.
      StarterKit.configure({ undoRedo: false, heading: { levels: [1, 2, 3] }, link: false }),
      Collaboration.configure({ document: conn.doc, field: 'lyrics' }),
      CollaborationCaret.configure({ provider: { awareness: conn.awareness } as any, user }),
    ],
    editorProps: {
      attributes: { 'data-placeholder': 'Lyrics and notes — everyone in the room sees typing live', spellcheck: 'true' },
    },
  }, [conn])

  useEffect(() => {
    editor?.commands.updateUser(user)
  }, [editor, user.name, user.color])

  const s = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      bold: !!e?.isActive('bold'), italic: !!e?.isActive('italic'),
      h1: !!e?.isActive('heading', { level: 1 }), h2: !!e?.isActive('heading', { level: 2 }), h3: !!e?.isActive('heading', { level: 3 }),
      ul: !!e?.isActive('bulletList'), ol: !!e?.isActive('orderedList'),
    }),
  })

  if (!editor) return null
  const run = (fn: () => void) => (ev: React.MouseEvent) => { ev.preventDefault(); fn() }
  const Tool = ({ on, label, title, onClick }: { on?: boolean; label: React.ReactNode; title: string; onClick: () => void }) => (
    <button type="button" className={`svr-tool${on ? ' on' : ''}`} title={title} aria-label={title} aria-pressed={!!on} onMouseDown={run(onClick)}>
      {label}
    </button>
  )
  const chain = () => editor.chain().focus()
  return (
    <div className="svr-editor">
      <div className="svr-tools" role="toolbar" aria-label="Formatting">
        <Tool title="Bold" label={<b>B</b>} on={s?.bold} onClick={() => chain().toggleBold().run()} />
        <Tool title="Italic" label={<i>I</i>} on={s?.italic} onClick={() => chain().toggleItalic().run()} />
        <Tool title="Heading 1" label="H1" on={s?.h1} onClick={() => chain().toggleHeading({ level: 1 }).run()} />
        <Tool title="Heading 2 (section, e.g. Verse)" label="H2" on={s?.h2} onClick={() => chain().toggleHeading({ level: 2 }).run()} />
        <Tool title="Heading 3" label="H3" on={s?.h3} onClick={() => chain().toggleHeading({ level: 3 }).run()} />
        <Tool title="Bulleted list" label="• List" on={s?.ul} onClick={() => chain().toggleBulletList().run()} />
        <Tool title="Numbered list" label="1. List" on={s?.ol} onClick={() => chain().toggleOrderedList().run()} />
        <Tool title="Undo" label="↶" onClick={() => chain().undo().run()} />
        <Tool title="Redo" label="↷" onClick={() => chain().redo().run()} />
      </div>
      <EditorContent editor={editor} />
    </div>
  )
}
