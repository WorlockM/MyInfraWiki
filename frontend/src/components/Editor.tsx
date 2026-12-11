import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useEditor, EditorContent, Editor as TipTapEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Underline from '@tiptap/extension-underline';
import TextAlign from '@tiptap/extension-text-align';
import Highlight from '@tiptap/extension-highlight';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import { ResizableImage } from './ResizableImage';
import Placeholder from '@tiptap/extension-placeholder';
import HorizontalRule from '@tiptap/extension-horizontal-rule';
import Table from '@tiptap/extension-table';
import TableRow from '@tiptap/extension-table-row';
import TableCell from '@tiptap/extension-table-cell';
import TableHeader from '@tiptap/extension-table-header';
import Typography from '@tiptap/extension-typography';
import CharacterCount from '@tiptap/extension-character-count';
import Link from '@tiptap/extension-link';
import { CodeBlockWithCopy } from './CodeBlockView';
import { Callout } from './CalloutExtension';
import { WikiLinkExtension } from './WikiLinkExtension';
import { TableOfContentsExtension } from './TableOfContentsExtension';
import { PageTreeExtension } from './PageTreeExtension';
import WikiLinkModal from './WikiLinkModal';
import HistoryModal from './HistoryModal';
import axios from 'axios';
import { showError } from '../toast';
import {
  Bold,
  Italic,
  Underline as UnderlineIcon,
  Heading1,
  Heading2,
  Heading3,
  List,
  ListOrdered,
  Quote,
  Code,
  Minus,
  Table as TableIcon,
  AlignLeft,
  AlignCenter,
  AlignRight,
  Highlighter,
  CheckSquare,
  Undo,
  Redo,
  Pencil,
  Save,
  X,
  Info,
  AlertTriangle,
  AlertCircle,
  Link as LinkIcon,
  Paperclip,
  BookOpen,
  Network,
  History,
  FileDown,
} from 'lucide-react';

const isMac = /Mac|iPhone|iPad|iPod/.test(navigator.platform);
const mod = isMac ? 'Cmd' : 'Ctrl';

interface EditorProps {
  pageId: string;
  onSaved: () => void;
  defaultEditing?: boolean;
  onNavigate?: (pageId: string) => void;
  onDirtyChange?: (dirty: boolean) => void;
  onRegisterDirtyCheck?: (fn: () => boolean) => void;
  existingPageIds?: string[];
}

interface PageData {
  id: string;
  title: string;
  content: string;
  updated_at: string;
}

type SaveStatus = 'idle' | 'saving' | 'saved' | 'error';

// Unsaved edits are kept in localStorage while editing, so a crashed or
// closed tab doesn't lose them
interface Draft {
  title: string;
  content: string;
  // updated_at of the page the edit started from, for conflict detection
  baseUpdatedAt: string | null;
  savedAt: string;
}

const draftKey = (pageId: string) => `myinfrawiki:draft:${pageId}`;

function readDraft(pageId: string): Draft | null {
  try {
    const raw = localStorage.getItem(draftKey(pageId));
    return raw ? (JSON.parse(raw) as Draft) : null;
  } catch {
    return null;
  }
}

function removeDraft(pageId: string) {
  try {
    localStorage.removeItem(draftKey(pageId));
  } catch {
    // storage unavailable
  }
}

interface BacklinkPage {
  id: string;
  title: string;
}

interface ToolbarButtonProps {
  onClick: () => void;
  active?: boolean;
  title: string;
  children: React.ReactNode;
  disabled?: boolean;
}

function ToolbarButton({ onClick, active, title, children, disabled }: ToolbarButtonProps) {
  return (
    <button
      className={`toolbar-btn ${active ? 'toolbar-btn--active' : ''}`}
      onClick={onClick}
      title={title}
      aria-label={title}
      disabled={disabled}
      type="button"
    >
      {children}
    </button>
  );
}

interface ToolbarProps {
  editor: TipTapEditor;
  onWikiLink: () => void;
  onAttachment: () => void;
}

function Toolbar({ editor, onWikiLink, onAttachment }: ToolbarProps) {
  return (
    <div className="editor-toolbar">
      <div className="toolbar-group">
        <ToolbarButton
          onClick={() => editor.chain().focus().undo().run()}
          title="Undo"
          disabled={!editor.can().undo()}
        >
          <Undo size={15} />
        </ToolbarButton>
        <ToolbarButton
          onClick={() => editor.chain().focus().redo().run()}
          title="Redo"
          disabled={!editor.can().redo()}
        >
          <Redo size={15} />
        </ToolbarButton>
      </div>

      <div className="toolbar-divider" />

      <div className="toolbar-group">
        <ToolbarButton
          onClick={() => editor.chain().focus().toggleBold().run()}
          active={editor.isActive('bold')}
          title="Bold (Cmd+B)"
        >
          <Bold size={15} />
        </ToolbarButton>
        <ToolbarButton
          onClick={() => editor.chain().focus().toggleItalic().run()}
          active={editor.isActive('italic')}
          title="Italic (Cmd+I)"
        >
          <Italic size={15} />
        </ToolbarButton>
        <ToolbarButton
          onClick={() => editor.chain().focus().toggleUnderline().run()}
          active={editor.isActive('underline')}
          title="Underline (Cmd+U)"
        >
          <UnderlineIcon size={15} />
        </ToolbarButton>
        <ToolbarButton
          onClick={() => editor.chain().focus().toggleHighlight().run()}
          active={editor.isActive('highlight')}
          title="Highlight"
        >
          <Highlighter size={15} />
        </ToolbarButton>
      </div>

      <div className="toolbar-divider" />

      <div className="toolbar-group">
        <ToolbarButton
          onClick={() => editor.chain().focus().toggleHeading({ level: 1 }).run()}
          active={editor.isActive('heading', { level: 1 })}
          title="Heading 1"
        >
          <Heading1 size={15} />
        </ToolbarButton>
        <ToolbarButton
          onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
          active={editor.isActive('heading', { level: 2 })}
          title="Heading 2"
        >
          <Heading2 size={15} />
        </ToolbarButton>
        <ToolbarButton
          onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()}
          active={editor.isActive('heading', { level: 3 })}
          title="Heading 3"
        >
          <Heading3 size={15} />
        </ToolbarButton>
      </div>

      <div className="toolbar-divider" />

      <div className="toolbar-group">
        <ToolbarButton
          onClick={() => editor.chain().focus().toggleBulletList().run()}
          active={editor.isActive('bulletList')}
          title="Bullet List"
        >
          <List size={15} />
        </ToolbarButton>
        <ToolbarButton
          onClick={() => editor.chain().focus().toggleOrderedList().run()}
          active={editor.isActive('orderedList')}
          title="Ordered List"
        >
          <ListOrdered size={15} />
        </ToolbarButton>
        <ToolbarButton
          onClick={() => editor.chain().focus().toggleTaskList().run()}
          active={editor.isActive('taskList')}
          title="Task List"
        >
          <CheckSquare size={15} />
        </ToolbarButton>
      </div>

      <div className="toolbar-divider" />

      <div className="toolbar-group">
        <ToolbarButton
          onClick={() => editor.chain().focus().toggleBlockquote().run()}
          active={editor.isActive('blockquote')}
          title="Blockquote"
        >
          <Quote size={15} />
        </ToolbarButton>
        <ToolbarButton
          onClick={() => editor.chain().focus().toggleCodeBlock().run()}
          active={editor.isActive('codeBlock')}
          title="Code Block"
        >
          <Code size={15} />
        </ToolbarButton>
        <ToolbarButton
          onClick={() => editor.chain().focus().setHorizontalRule().run()}
          title="Horizontal Rule"
        >
          <Minus size={15} />
        </ToolbarButton>
      </div>

      <div className="toolbar-divider" />

      <div className="toolbar-group">
        <ToolbarButton
          onClick={() => editor.chain().focus().setTextAlign('left').run()}
          active={editor.isActive({ textAlign: 'left' })}
          title="Align Left"
        >
          <AlignLeft size={15} />
        </ToolbarButton>
        <ToolbarButton
          onClick={() => editor.chain().focus().setTextAlign('center').run()}
          active={editor.isActive({ textAlign: 'center' })}
          title="Align Center"
        >
          <AlignCenter size={15} />
        </ToolbarButton>
        <ToolbarButton
          onClick={() => editor.chain().focus().setTextAlign('right').run()}
          active={editor.isActive({ textAlign: 'right' })}
          title="Align Right"
        >
          <AlignRight size={15} />
        </ToolbarButton>
      </div>

      <div className="toolbar-divider" />

      <div className="toolbar-group">
        <ToolbarButton
          onClick={() =>
            editor
              .chain()
              .focus()
              .insertTable({ rows: 3, cols: 3, withHeaderRow: true })
              .run()
          }
          title="Insert Table"
        >
          <TableIcon size={15} />
        </ToolbarButton>
      </div>

      <div className="toolbar-divider" />

      <div className="toolbar-group">
        <ToolbarButton
          onClick={() => editor.chain().focus().insertCallout('info').run()}
          title="Info callout"
        >
          <Info size={15} />
        </ToolbarButton>
        <ToolbarButton
          onClick={() => editor.chain().focus().insertCallout('warning').run()}
          title="Warning callout"
        >
          <AlertTriangle size={15} />
        </ToolbarButton>
        <ToolbarButton
          onClick={() => editor.chain().focus().insertCallout('error').run()}
          title="Error callout"
        >
          <AlertCircle size={15} />
        </ToolbarButton>
      </div>

      <div className="toolbar-divider" />

      <div className="toolbar-group">
        <ToolbarButton
          onClick={onWikiLink}
          active={editor.isActive('wikiLink')}
          title="Internal page link"
        >
          <LinkIcon size={15} />
        </ToolbarButton>
        <ToolbarButton onClick={onAttachment} title="Attach file">
          <Paperclip size={15} />
        </ToolbarButton>
        <ToolbarButton
          onClick={() => editor.chain().focus().insertTableOfContents().run()}
          title="Table of Contents"
        >
          <BookOpen size={15} />
        </ToolbarButton>
        <ToolbarButton
          onClick={() => editor.chain().focus().insertPageTree().run()}
          title="Child pages"
        >
          <Network size={15} />
        </ToolbarButton>
      </div>
    </div>
  );
}

async function uploadImage(file: File): Promise<string> {
  const formData = new FormData();
  formData.append('file', file);
  const res = await axios.post<{ url: string }>('/api/upload', formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });
  return res.data.url;
}

export default function Editor({
  pageId,
  onSaved,
  defaultEditing = false,
  onNavigate,
  onDirtyChange,
  onRegisterDirtyCheck,
  existingPageIds,
}: EditorProps) {
  const [title, setTitle] = useState('');
  const [isEditing, setIsEditing] = useState(defaultEditing);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('idle');
  const [loading, setLoading] = useState(true);
  const [wordCount, setWordCount] = useState(0);
  const [wikiLinkModalOpen, setWikiLinkModalOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [titleError, setTitleError] = useState('');
  const [backlinks, setBacklinks] = useState<BacklinkPage[]>([]);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [conflictDetected, setConflictDetected] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);

  const titleRef = useRef(title);
  const updatedAtRef = useRef<string | null>(null);
  titleRef.current = title;

  const isDirtyRef = useRef(false);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const originalTitleRef = useRef('');
  const originalContentRef = useRef('');

  const setDirty = useCallback(
    (dirty: boolean) => {
      isDirtyRef.current = dirty;
      onDirtyChange?.(dirty);
    },
    [onDirtyChange]
  );

  // Register dirty check function for parent. Unregister on unmount, or a
  // deleted-while-dirty page keeps answering "dirty" for the next navigation.
  useEffect(() => {
    if (onRegisterDirtyCheck) {
      onRegisterDirtyCheck(() => isDirtyRef.current);
      return () => onRegisterDirtyCheck(() => false);
    }
  }, [onRegisterDirtyCheck]);

  // beforeunload warning when dirty
  useEffect(() => {
    const handler = (e: BeforeUnloadEvent) => {
      if (isDirtyRef.current) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, []);

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        codeBlock: false,
        horizontalRule: false,
      }),
      Underline,
      TextAlign.configure({ types: ['heading', 'paragraph'] }),
      Highlight,
      TaskList,
      TaskItem.configure({ nested: true }),
      ResizableImage,
      Placeholder.configure({ placeholder: 'Start writing...' }),
      CodeBlockWithCopy,
      Callout,
      WikiLinkExtension,
      TableOfContentsExtension,
      PageTreeExtension,
      Link.configure({
        openOnClick: true,
        autolink: true,
        linkOnPaste: true,
        HTMLAttributes: { target: '_blank', rel: 'noopener noreferrer' },
      }),
      HorizontalRule,
      Table.configure({ resizable: true }),
      TableRow,
      TableCell,
      TableHeader,
      Typography,
      CharacterCount,
    ],
    content: '',
    editable: defaultEditing,
    onUpdate: ({ editor }) => {
      setWordCount(editor.storage.characterCount?.words() ?? 0);
      setDirty(true);
    },
    editorProps: {
      handleClick: (_view, _pos, event) => {
        const target = event.target as HTMLElement;
        const wikiLinkEl = target.closest('.wiki-link') as HTMLElement | null;
        if (wikiLinkEl) {
          const pageId = wikiLinkEl.getAttribute('data-page-id');
          if (pageId && onNavigate) {
            onNavigate(pageId);
            return true;
          }
        }
        return false;
      },
      handleDrop: (view, event, _slice, moved) => {
        if (!moved && event.dataTransfer?.files.length) {
          const files = Array.from(event.dataTransfer.files).filter((f) =>
            f.type.startsWith('image/')
          );
          if (files.length) {
            event.preventDefault();
            files.forEach(async (file) => {
              try {
                const url = await uploadImage(file);
                const { schema } = view.state;
                const coordinates = view.posAtCoords({
                  left: event.clientX,
                  top: event.clientY,
                });
                const node = schema.nodes.image.create({ src: url });
                // Fall back to the cursor: position 0 sits before the first
                // block, where an inline node is a schema violation
                const pos = coordinates?.pos ?? view.state.selection.from;
                view.dispatch(view.state.tr.insert(pos, node));
              } catch (err) {
                showError('Image upload failed', err);
              }
            });
            return true;
          }
        }
        return false;
      },
      handlePaste: (view, event) => {
        const items = Array.from(event.clipboardData?.items ?? []);
        const imageItems = items.filter((item) => item.type.startsWith('image/'));
        if (imageItems.length) {
          event.preventDefault();
          // Insert via the view, not the `editor` binding: that closure is
          // captured before useEditor returns an instance and stays null.
          imageItems.forEach(async (item) => {
            const file = item.getAsFile();
            if (!file) return;
            try {
              const url = await uploadImage(file);
              const { schema } = view.state;
              const node = schema.nodes.image.create({ src: url });
              view.dispatch(view.state.tr.replaceSelectionWith(node));
            } catch (err) {
              showError('Image upload failed', err);
            }
          });
          return true;
        }
        return false;
      },
    },
  });

  // Save a draft shortly after each change while editing
  const draftTimerRef = useRef<number | undefined>(undefined);
  const scheduleDraftSave = useCallback(() => {
    if (!editor) return;
    window.clearTimeout(draftTimerRef.current);
    draftTimerRef.current = window.setTimeout(() => {
      if (!isDirtyRef.current) return;
      const value: Draft = {
        title: titleRef.current,
        content: editor.getHTML(),
        baseUpdatedAt: updatedAtRef.current,
        savedAt: new Date().toISOString(),
      };
      try {
        localStorage.setItem(draftKey(pageId), JSON.stringify(value));
      } catch {
        // storage full or unavailable: drafts are best-effort
      }
    }, 1000);
  }, [editor, pageId]);

  const clearDraft = useCallback(() => {
    window.clearTimeout(draftTimerRef.current);
    removeDraft(pageId);
  }, [pageId]);

  useEffect(() => {
    if (!editor) return;
    const onUpdate = () => {
      if (editor.isEditable) scheduleDraftSave();
    };
    editor.on('update', onUpdate);
    return () => {
      editor.off('update', onUpdate);
    };
  }, [editor, scheduleDraftSave]);

  useEffect(() => () => window.clearTimeout(draftTimerRef.current), []);

  // The browser tab shows the page title; when printing, the title alone is
  // used, as browsers take it as the default PDF file name
  useEffect(() => {
    document.title = title ? `${title} – MyInfraWiki` : 'MyInfraWiki';
  }, [title]);

  useEffect(() => {
    const before = () => {
      document.title = titleRef.current || 'Untitled';
    };
    const after = () => {
      document.title = titleRef.current ? `${titleRef.current} – MyInfraWiki` : 'MyInfraWiki';
    };
    window.addEventListener('beforeprint', before);
    window.addEventListener('afterprint', after);
    return () => {
      window.removeEventListener('beforeprint', before);
      window.removeEventListener('afterprint', after);
      document.title = 'MyInfraWiki';
    };
  }, []);

  // Keep pageTree storage up to date
  useEffect(() => {
    if (!editor) return;
    editor.storage.pageTree.currentPageId = pageId;
    editor.storage.pageTree.onNavigate = onNavigate ?? null;
  }, [editor, pageId, onNavigate]);

  // Sync editable state with TipTap
  useEffect(() => {
    if (!editor) return;
    editor.setEditable(isEditing, false);
    if (isEditing) {
      setTimeout(() => editor.commands.focus('end'), 0);
    }
  }, [editor, isEditing]);

  // Load page data
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setDirty(false);

    axios
      .get<PageData>(`/api/pages/${pageId}`)
      .then((res) => {
        if (cancelled) return;
        setTitle(res.data.title);
        setUpdatedAt(res.data.updated_at);
        updatedAtRef.current = res.data.updated_at;
        setConflictDetected(false);
        editor?.commands.setContent(res.data.content || '');
        setWordCount(editor?.storage.characterCount?.words() ?? 0);
        setLoading(false);
        setDirty(false);

        const saved = readDraft(pageId);
        if (saved && (saved.title !== res.data.title || saved.content !== (res.data.content || ''))) {
          setDraft(saved);
        } else if (saved) {
          removeDraft(pageId);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          showError('Could not load page', err);
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [pageId, editor]); // eslint-disable-line react-hooks/exhaustive-deps

  // Fetch backlinks whenever the page changes or is saved
  useEffect(() => {
    axios
      .get<BacklinkPage[]>(`/api/pages/${pageId}/backlinks`)
      .then((res) => setBacklinks(res.data))
      .catch(() => setBacklinks([]));
  }, [pageId, saveStatus]); // re-fetch after save (saveStatus goes 'saved')

  const save = useCallback(async (force = false): Promise<'success' | 'conflict' | 'error'> => {
    if (!editor) return 'error';

    const currentTitle = titleRef.current.trim();
    if (!currentTitle) {
      setTitleError('Page title cannot be empty');
      titleInputRef.current?.focus();
      return 'error';
    }

    setTitleError('');
    setSaveStatus('saving');
    try {
      const body: Record<string, unknown> = {
        title: currentTitle,
        content: editor.getHTML(),
      };
      if (!force && updatedAtRef.current !== null) {
        body.last_known_updated_at = updatedAtRef.current;
      }
      const res = await axios.put<PageData>(`/api/pages/${pageId}`, body);
      const serverUpdatedAt = res.data.updated_at;
      setUpdatedAt(serverUpdatedAt);
      updatedAtRef.current = serverUpdatedAt;
      setSaveStatus('saved');
      setDirty(false);
      clearDraft();
      setDraft(null);
      onSaved();
      setTimeout(() => setSaveStatus('idle'), 2000);
      return 'success';
    } catch (err: unknown) {
      if (axios.isAxiosError(err) && err.response?.status === 409) {
        setSaveStatus('idle');
        setConflictDetected(true);
        return 'conflict';
      }
      showError('Could not save page', err);
      setSaveStatus('error');
      return 'error';
    }
  }, [editor, pageId, onSaved, setDirty, clearDraft]);

  const handleSave = useCallback(async () => {
    const currentTitle = titleRef.current.trim();
    if (!currentTitle) {
      setTitleError('Page title cannot be empty');
      titleInputRef.current?.focus();
      return;
    }
    const result = await save();
    if (result === 'success') {
      setIsEditing(false);
    }
  }, [save]);

  // Start editing from the latest version of the page: it may have been
  // changed elsewhere since it was opened here
  const handleEdit = useCallback(async () => {
    if (!editor) return;
    try {
      const res = await axios.get<PageData>(`/api/pages/${pageId}`);
      if (res.data.updated_at !== updatedAtRef.current) {
        setTitle(res.data.title);
        titleRef.current = res.data.title;
        setUpdatedAt(res.data.updated_at);
        updatedAtRef.current = res.data.updated_at;
        editor.commands.setContent(res.data.content || '');
        setWordCount(editor.storage.characterCount?.words() ?? 0);
      }
    } catch {
      // Edit what is loaded; a changed page is still caught as a conflict on save
    }
    originalTitleRef.current = titleRef.current;
    originalContentRef.current = editor.getHTML();
    setIsEditing(true);
  }, [editor, pageId]);

  const restoreDraft = () => {
    if (!draft || !editor) return;
    if (!isEditing) {
      originalTitleRef.current = titleRef.current;
      originalContentRef.current = editor.getHTML();
    }
    setTitle(draft.title);
    titleRef.current = draft.title;
    editor.commands.setContent(draft.content);
    setWordCount(editor.storage.characterCount?.words() ?? 0);
    // Saving checks against the version the draft was based on, so changes
    // made elsewhere in the meantime show up as a conflict
    if (draft.baseUpdatedAt) updatedAtRef.current = draft.baseUpdatedAt;
    setDraft(null);
    setDirty(true);
    setIsEditing(true);
  };

  const discardDraft = () => {
    clearDraft();
    setDraft(null);
  };

  const handleCancel = () => {
    if (isDirtyRef.current) {
      const confirmed = window.confirm('Are you sure you want to discard your changes? All unsaved changes will be lost.');
      if (!confirmed) return;
    }
    setTitle(originalTitleRef.current);
    setTitleError('');
    editor?.commands.setContent(originalContentRef.current);
    // Back to the version on the server, as it was when editing started
    updatedAtRef.current = updatedAt;
    setDirty(false);
    clearDraft();
    setIsEditing(false);
  };

  const handleTitleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setTitle(e.target.value);
    setDirty(true);
    scheduleDraftSave();
    if (e.target.value.trim()) {
      setTitleError('');
    }
  };

  const handleTitleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      editor?.commands.focus();
    }
  };

  const attachmentInputRef = useRef<HTMLInputElement>(null);

  const handleAttachmentSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = ''; // allow picking the same file again later
    if (!file || !editor) return;
    try {
      const formData = new FormData();
      formData.append('file', file);
      const res = await axios.post<{ url: string; name: string }>('/api/upload-attachment', formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
      });
      editor
        .chain()
        .focus()
        .insertContent({
          type: 'text',
          text: res.data.name,
          marks: [{ type: 'link', attrs: { href: res.data.url } }],
        })
        .run();
    } catch (err) {
      showError('Attachment upload failed', err);
    }
  };

  const handleWikiLinkSelect = useCallback(
    (selectedPageId: string, selectedPageTitle: string) => {
      setWikiLinkModalOpen(false);
      if (!editor) return;

      const { state } = editor;
      const { selection } = state;
      const hasSelection = !selection.empty;

      if (hasSelection) {
        editor
          .chain()
          .focus()
          .setWikiLink({ pageId: selectedPageId, pageTitle: selectedPageTitle })
          .run();
      } else {
        editor
          .chain()
          .focus()
          .insertContent({
            type: 'text',
            text: selectedPageTitle,
            marks: [
              {
                type: 'wikiLink',
                attrs: { pageId: selectedPageId, pageTitle: selectedPageTitle },
              },
            ],
          })
          .run();
      }
    },
    [editor]
  );

  // PDF export uses the browser's print dialog ("Save as PDF"): a real PDF
  // with selectable text. The print stylesheet in globals.css takes care of
  // layout and the light theme.
  const handlePdf = useCallback(() => {
    window.print();
  }, []);

  // Cmd+S / Ctrl+S to save — Cmd+E / Ctrl+E to edit
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      // Ignore shortcuts while a modal (search, history, link picker) is open
      if (document.querySelector('[role="dialog"]')) return;
      if (e.key === 's' && isEditing) {
        e.preventDefault();
        handleSave();
      } else if (e.key === 'e' && !isEditing) {
        e.preventDefault();
        handleEdit();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [isEditing, handleSave, handleEdit]);

  // In read mode, mark internal links whose target page no longer exists
  useEffect(() => {
    if (isEditing || loading || !existingPageIds) return;
    const ids = new Set(existingPageIds);
    const raf = requestAnimationFrame(() => {
      document
        .querySelectorAll<HTMLElement>('.editor-content-area .wiki-link')
        .forEach((el) => {
          const target = el.getAttribute('data-page-id');
          const broken = !!target && !ids.has(target);
          el.classList.toggle('wiki-link--broken', broken);
          if (broken) {
            el.title = 'This page no longer exists';
          } else {
            el.removeAttribute('title');
          }
        });
    });
    return () => cancelAnimationFrame(raf);
  }, [existingPageIds, isEditing, loading, updatedAt]);

  if (loading) {
    return (
      <div className="editor-loading">
        <div className="editor-loading-spinner" />
      </div>
    );
  }

  return (
    <div className="editor-container">
      <div className="editor-header">
        <div style={{ flex: 1 }}>
          {isEditing ? (
            <>
              <input
                ref={titleInputRef}
                className="editor-title-input"
                type="text"
                value={title}
                onChange={handleTitleChange}
                onFocus={() => { if (title === 'Untitled') setTitle(''); }}
                onBlur={() => { if (title === '') setTitle('Untitled'); }}
                onKeyDown={handleTitleKeyDown}
                placeholder="Untitled"
                aria-label="Page title"
              />
              {titleError && <div className="title-error">{titleError}</div>}
            </>
          ) : (
            <h1 className="editor-title-view">{title || 'Untitled'}</h1>
          )}
        </div>

        <div className="editor-meta">
          {saveStatus === 'saving' && <span className="save-status save-status--saving">Saving...</span>}
          {saveStatus === 'saved' && <span className="save-status save-status--saved">Saved</span>}
          {saveStatus === 'error' && <span className="save-status save-status--error">Save failed</span>}
          <span className="word-count">{wordCount} words</span>

          {isEditing ? (
            <>
              <button className="btn-mode btn-mode--cancel" onClick={handleCancel} title="Discard changes">
                <X size={14} />
                Cancel
              </button>
              <button className="btn-mode btn-mode--save" onClick={handleSave} title={`Save (${mod}+S)`}>
                <Save size={14} />
                Save
              </button>
            </>
          ) : (
            <>
              <button className="btn-mode btn-mode--history" onClick={() => setHistoryOpen(true)} title="Page history">
                <History size={14} />
                History
              </button>
              <button className="btn-mode btn-mode--pdf" onClick={handlePdf} title="Export as PDF">
                <FileDown size={14} />
                PDF
              </button>
              <button className="btn-mode btn-mode--edit" onClick={handleEdit} title={`Edit page (${mod}+E)`}>
                <Pencil size={14} />
                Edit
              </button>
            </>
          )}
        </div>
      </div>

      {isEditing && editor && (
        <Toolbar
          editor={editor}
          onWikiLink={() => setWikiLinkModalOpen(true)}
          onAttachment={() => attachmentInputRef.current?.click()}
        />
      )}
      <input
        ref={attachmentInputRef}
        type="file"
        style={{ display: 'none' }}
        onChange={handleAttachmentSelected}
        aria-hidden="true"
        tabIndex={-1}
      />

      {draft && (
        <div className="conflict-banner">
          <span>
            Unsaved changes from{' '}
            {new Date(draft.savedAt).toLocaleString(undefined, {
              day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit',
            })}{' '}
            were found for this page.
          </span>
          <button onClick={restoreDraft}>Restore</button>
          <button onClick={discardDraft}>Discard</button>
        </div>
      )}

      {conflictDetected && (
        <div className="conflict-banner">
          <span>This page was modified elsewhere since you started editing.</span>
          <button
            onClick={async () => {
              setConflictDetected(false);
              const result = await save(true);
              if (result === 'success') setIsEditing(false);
            }}
          >
            Overwrite
          </button>
          <button
            onClick={() => {
              setConflictDetected(false);
              setLoading(true);
              axios.get<PageData>(`/api/pages/${pageId}`).then((res) => {
                setTitle(res.data.title);
                setUpdatedAt(res.data.updated_at);
                updatedAtRef.current = res.data.updated_at;
                editor?.commands.setContent(res.data.content || '');
                setWordCount(editor?.storage.characterCount?.words() ?? 0);
                setDirty(false);
                clearDraft();
                setIsEditing(false);
                setLoading(false);
              }).catch((err) => {
                showError('Could not reload page', err);
                setLoading(false);
              });
            }}
          >
            Discard &amp; reload
          </button>
        </div>
      )}

      <div className={`editor-content-area ${!isEditing ? 'editor-content-area--readonly' : ''}`}>
        <EditorContent editor={editor} className="tiptap-editor" />

        {!isEditing && updatedAt && (
          <div className="page-updated-at">
            Last updated {new Date(updatedAt).toLocaleString(undefined, {
              day: '2-digit', month: 'short', year: 'numeric',
              hour: '2-digit', minute: '2-digit',
            })}
          </div>
        )}

        {!isEditing && backlinks.length > 0 && (
          <div className="backlinks-section">
            <div className="backlinks-header">Linked from</div>
            <ul className="backlinks-list">
              {backlinks.map((bl) => (
                <li key={bl.id}>
                  <button className="backlink-item" onClick={() => onNavigate?.(bl.id)}>
                    {bl.title || 'Untitled'}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>

      {wikiLinkModalOpen && (
        <WikiLinkModal
          onClose={() => setWikiLinkModalOpen(false)}
          onSelect={handleWikiLinkSelect}
        />
      )}

      {historyOpen && (
        <HistoryModal
          pageId={pageId}
          currentContent={editor?.getHTML() ?? ''}
          onClose={() => setHistoryOpen(false)}
          onRestored={() => {
            setHistoryOpen(false);
            onSaved();
            axios.get<PageData>(`/api/pages/${pageId}`).then((res) => {
              setTitle(res.data.title);
              // Track the new updated_at, or the next save is a false conflict
              setUpdatedAt(res.data.updated_at);
              updatedAtRef.current = res.data.updated_at;
              editor?.commands.setContent(res.data.content || '');
              setWordCount(editor?.storage.characterCount?.words() ?? 0);
              setDirty(false);
            }).catch((err) => showError('Could not reload page', err));
          }}
        />
      )}
    </div>
  );
}
