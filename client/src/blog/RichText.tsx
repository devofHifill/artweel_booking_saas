import { useCallback, useState } from 'react';
import { EditorContent, Node, mergeAttributes, useEditor, type Editor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Image from '@tiptap/extension-image';
import { TableKit } from '@tiptap/extension-table';
import { Placeholder } from '@tiptap/extensions';
import { Modal } from '../components/layout';
import { ImageLibrary } from './ImageLibrary';

/**
 * The post body editor (TipTap). It produces HTML that the server's sanitiser
 * accepts as-is; the server sanitises it again regardless, so nothing here is
 * a security boundary — it only keeps what the writer sees equal to what
 * gets published.
 */

// --- Custom blocks -------------------------------------------------------------

/**
 * A call-to-action placeholder. Stored as <hr data-cta="key">; the public
 * page swaps it for the site's own CTA box. Parsed before the plain divider,
 * which would otherwise claim every <hr>.
 */
const CtaBlock = Node.create<{ labels: Record<string, string> }>({
  name: 'ctaBlock',
  group: 'block',
  atom: true,
  selectable: true,
  draggable: true,
  addOptions() {
    return { labels: {} };
  },
  addAttributes() {
    return {
      key: {
        default: null,
        parseHTML: (el) => el.getAttribute('data-cta'),
        renderHTML: (attrs) => ({ 'data-cta': attrs.key }),
      },
    };
  },
  parseHTML() {
    return [
      { tag: 'hr[data-cta]', priority: 1000 },
      { tag: 'div[data-cta]', priority: 1000 },
    ];
  },
  renderHTML({ HTMLAttributes }) {
    return ['hr', HTMLAttributes];
  },
  addNodeView() {
    return ({ node }) => {
      const dom = document.createElement('div');
      dom.className = 'blog-ed-cta';
      dom.contentEditable = 'false';
      const key = String(node.attrs.key ?? '');
      dom.textContent = `Call to action: ${this.options.labels[key] ?? key}`;
      return { dom };
    };
  },
});

const YOUTUBE_EMBED = /^https:\/\/(www\.)?(youtube-nocookie\.com|youtube\.com)\/embed\/[A-Za-z0-9_-]{6,20}/;

/** A YouTube video, stored as a bare iframe on the privacy-enhanced domain. */
const YoutubeEmbed = Node.create({
  name: 'youtubeEmbed',
  group: 'block',
  atom: true,
  selectable: true,
  draggable: true,
  addAttributes() {
    return { src: { default: null } };
  },
  parseHTML() {
    return [
      {
        tag: 'iframe[src]',
        getAttrs: (el) => (YOUTUBE_EMBED.test((el as HTMLElement).getAttribute('src') ?? '') ? null : false),
      },
    ];
  },
  renderHTML({ HTMLAttributes }) {
    return ['iframe', mergeAttributes(HTMLAttributes, { title: 'YouTube video', allowfullscreen: 'true' })];
  },
  addNodeView() {
    return ({ node }) => {
      const dom = document.createElement('div');
      dom.className = 'blog-ed-video';
      dom.contentEditable = 'false';
      const frame = document.createElement('iframe');
      frame.src = String(node.attrs.src);
      frame.title = 'YouTube video';
      frame.tabIndex = -1;
      dom.appendChild(frame);
      return { dom };
    };
  },
});

/** Any of the usual YouTube addresses → the privacy-enhanced embed URL. */
export function youtubeEmbedUrl(input: string): string | null {
  const text = input.trim();
  const patterns = [
    /youtu\.be\/([A-Za-z0-9_-]{6,20})/,
    /youtube(?:-nocookie)?\.com\/(?:embed|shorts|live)\/([A-Za-z0-9_-]{6,20})/,
    /youtube\.com\/watch\?(?:.*&)?v=([A-Za-z0-9_-]{6,20})/,
  ];
  for (const p of patterns) {
    const m = text.match(p);
    if (m) return `https://www.youtube-nocookie.com/embed/${m[1]}`;
  }
  return null;
}

// --- Editor --------------------------------------------------------------------

export function RichText({
  initialHtml,
  onChange,
  ctaBlocks,
  editable = true,
}: {
  initialHtml: string;
  onChange: (html: string) => void;
  ctaBlocks: { key: string; label: string }[];
  editable?: boolean;
}) {
  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [2, 3, 4] },
        code: false,
        codeBlock: false,
        link: {
          openOnClick: false,
          autolink: true,
          defaultProtocol: 'https',
          // The server decides rel/target; the editor only records nofollow.
          HTMLAttributes: { target: null, rel: null },
        },
      }),
      Image.configure({ inline: false }),
      TableKit.configure({ table: { resizable: false } }),
      Placeholder.configure({ placeholder: 'Start writing… Use H2 headings for the sections; they build the table of contents.' }),
      CtaBlock.configure({ labels: Object.fromEntries(ctaBlocks.map((c) => [c.key, c.label])) }),
      YoutubeEmbed,
    ],
    content: initialHtml,
    editable,
    shouldRerenderOnTransaction: true,
    // Trailing empty paragraphs are just where the cursor was; don't publish them.
    onUpdate: ({ editor: e }) => onChange(e.isEmpty ? '' : e.getHTML().replace(/(<p><\/p>)+$/, '')),
    editorProps: { attributes: { class: 'blog-ed-prose', 'aria-label': 'Post body' } },
  });

  if (!editor) return null;

  return (
    <div className={editable ? 'blog-ed' : 'blog-ed readonly'}>
      {editable && <Toolbar editor={editor} ctaBlocks={ctaBlocks} />}
      <EditorContent editor={editor} />
    </div>
  );
}

type Dialog = null | 'link' | 'image' | 'video' | 'alt' | 'cta';

/** Outside Toolbar so it keeps its identity across renders (no remounts while typing). */
function B({
  label,
  title,
  active,
  onClick,
  disabled,
}: {
  label: string;
  title: string;
  active?: boolean;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      className={active ? 'blog-tb on' : 'blog-tb'}
      title={title}
      aria-label={title}
      aria-pressed={active}
      disabled={disabled}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
    >
      {label}
    </button>
  );
}

function Toolbar({ editor, ctaBlocks }: { editor: Editor; ctaBlocks: { key: string; label: string }[] }) {
  const [dialog, setDialog] = useState<Dialog>(null);
  /*
    Stable on purpose. The toolbar re-renders on every editor transaction, and
    Modal re-runs its focus effect whenever onClose changes: a new arrow each
    render made the dialog and the editor trade focus forever and hung the tab.
  */
  const close = useCallback(() => setDialog(null), []);
  const chain = () => editor.chain().focus();
  const inTable = editor.isActive('table');

  return (
    <>
      <div className="blog-ed-toolbar" role="toolbar" aria-label="Formatting">
        <B label="H2" title="Section heading" active={editor.isActive('heading', { level: 2 })} onClick={() => chain().toggleHeading({ level: 2 }).run()} />
        <B label="H3" title="Sub-heading" active={editor.isActive('heading', { level: 3 })} onClick={() => chain().toggleHeading({ level: 3 }).run()} />
        <B label="H4" title="Minor heading" active={editor.isActive('heading', { level: 4 })} onClick={() => chain().toggleHeading({ level: 4 }).run()} />
        <span className="blog-tb-sep" />
        <B label="B" title="Bold" active={editor.isActive('bold')} onClick={() => chain().toggleBold().run()} />
        <B label="I" title="Italic" active={editor.isActive('italic')} onClick={() => chain().toggleItalic().run()} />
        <B label="U" title="Underline" active={editor.isActive('underline')} onClick={() => chain().toggleUnderline().run()} />
        <B label="Link" title="Link" active={editor.isActive('link')} onClick={() => setDialog('link')} />
        <span className="blog-tb-sep" />
        <B label="• List" title="Bulleted list" active={editor.isActive('bulletList')} onClick={() => chain().toggleBulletList().run()} />
        <B label="1. List" title="Numbered list" active={editor.isActive('orderedList')} onClick={() => chain().toggleOrderedList().run()} />
        <B label="Quote" title="Quote" active={editor.isActive('blockquote')} onClick={() => chain().toggleBlockquote().run()} />
        <B label="Divider" title="Divider" onClick={() => chain().setHorizontalRule().run()} />
        <span className="blog-tb-sep" />
        <B label="Image" title="Insert an image" onClick={() => setDialog('image')} />
        {editor.isActive('image') && <B label="Alt text" title="Edit the image's alt text" onClick={() => setDialog('alt')} />}
        <B label="Video" title="Embed a YouTube video" onClick={() => setDialog('video')} />
        <B label="Table" title="Insert a table" active={inTable} onClick={() => chain().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()} disabled={inTable} />
        {ctaBlocks.length > 0 && <B label="CTA" title="Insert a call to action" onClick={() => setDialog('cta')} />}
        <span className="blog-tb-sep" />
        <B label="Undo" title="Undo" onClick={() => chain().undo().run()} disabled={!editor.can().undo()} />
        <B label="Redo" title="Redo" onClick={() => chain().redo().run()} disabled={!editor.can().redo()} />
      </div>

      {inTable && (
        <div className="blog-ed-toolbar sub-bar" role="toolbar" aria-label="Table">
          <span className="tiny muted">Table:</span>
          <B label="+ Row" title="Add a row below" onClick={() => chain().addRowAfter().run()} />
          <B label="− Row" title="Delete this row" onClick={() => chain().deleteRow().run()} />
          <B label="+ Column" title="Add a column to the right" onClick={() => chain().addColumnAfter().run()} />
          <B label="− Column" title="Delete this column" onClick={() => chain().deleteColumn().run()} />
          <B label="Delete table" title="Delete the table" onClick={() => chain().deleteTable().run()} />
        </div>
      )}

      {dialog === 'link' && <LinkDialog editor={editor} onClose={close} />}
      {dialog === 'image' && (
        <ImageLibrary
          title="Insert an image"
          onClose={close}
          onPick={(image, alt) => {
            chain().setImage({ src: image.url, alt, width: image.width, height: image.height } as never).run();
            setDialog(null);
          }}
        />
      )}
      {dialog === 'alt' && <AltDialog editor={editor} onClose={close} />}
      {dialog === 'video' && <VideoDialog editor={editor} onClose={close} />}
      {dialog === 'cta' && (
        <Modal title="Insert a call to action" subtitle="The site's own box appears here on the published page." onClose={close}>
          <div className="blog-cta-pick">
            {ctaBlocks.map((c) => (
              <button
                key={c.key}
                type="button"
                onClick={() => {
                  chain().insertContent([{ type: 'ctaBlock', attrs: { key: c.key } }, { type: 'paragraph' }]).run();
                  setDialog(null);
                }}
              >
                {c.label}
              </button>
            ))}
          </div>
        </Modal>
      )}
    </>
  );
}

function LinkDialog({ editor, onClose }: { editor: Editor; onClose: () => void }) {
  const current = editor.getAttributes('link') as { href?: string; rel?: string | null };
  const [href, setHref] = useState(current.href ?? '');
  const [nofollow, setNofollow] = useState(/\bnofollow\b/.test(current.rel ?? ''));

  function apply(e: React.FormEvent) {
    e.preventDefault();
    let url = href.trim();
    if (!url) return;
    if (!/^(https?:|mailto:|tel:|\/|#)/i.test(url)) url = `https://${url}`;
    editor
      .chain()
      .focus()
      .extendMarkRange('link')
      .setLink({ href: url, rel: nofollow ? 'nofollow' : null } as never)
      .run();
    onClose();
  }

  return (
    <Modal
      title={current.href ? 'Edit link' : 'Add a link'}
      subtitle="Select the words first, then add the link."
      onClose={onClose}
      footer={
        <>
          {current.href && (
            <button
              type="button"
              className="danger"
              onClick={() => {
                editor.chain().focus().extendMarkRange('link').unsetLink().run();
                onClose();
              }}
            >
              Remove link
            </button>
          )}
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form="blogLinkForm" className="primary" disabled={!href.trim()}>
            Apply
          </button>
        </>
      }
    >
      <form id="blogLinkForm" onSubmit={apply}>
        <label htmlFor="blogLinkHref">Address</label>
        <input id="blogLinkHref" autoFocus value={href} onChange={(e) => setHref(e.target.value)} placeholder="https://… or /pricing" style={{ width: '100%' }} />
        <label className="blog-check">
          <input type="checkbox" checked={nofollow} onChange={(e) => setNofollow(e.target.checked)} />
          Don't pass ranking to this site (nofollow) — for paid or untrusted links
        </label>
      </form>
    </Modal>
  );
}

function AltDialog({ editor, onClose }: { editor: Editor; onClose: () => void }) {
  const [alt, setAlt] = useState(String(editor.getAttributes('image').alt ?? ''));
  return (
    <Modal
      title="Alt text"
      onClose={onClose}
      footer={
        <>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="primary"
            disabled={!alt.trim()}
            onClick={() => {
              editor.chain().focus().updateAttributes('image', { alt: alt.trim() }).run();
              onClose();
            }}
          >
            Save
          </button>
        </>
      }
    >
      <label htmlFor="blogAltEdit">Describe the image</label>
      <input id="blogAltEdit" autoFocus maxLength={300} value={alt} onChange={(e) => setAlt(e.target.value)} style={{ width: '100%' }} />
    </Modal>
  );
}

function VideoDialog({ editor, onClose }: { editor: Editor; onClose: () => void }) {
  const [url, setUrl] = useState('');
  const embed = youtubeEmbedUrl(url);
  return (
    <Modal
      title="Embed a YouTube video"
      subtitle="Only YouTube is allowed. It plays from youtube-nocookie.com, which sets no tracking cookies until played."
      onClose={onClose}
      footer={
        <>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="primary"
            disabled={!embed}
            onClick={() => {
              editor.chain().focus().insertContent([{ type: 'youtubeEmbed', attrs: { src: embed } }, { type: 'paragraph' }]).run();
              onClose();
            }}
          >
            Embed
          </button>
        </>
      }
    >
      <label htmlFor="blogVideoUrl">YouTube address</label>
      <input id="blogVideoUrl" autoFocus value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://www.youtube.com/watch?v=…" style={{ width: '100%' }} />
      {url.trim() && !embed && <p className="field-error">That isn't a YouTube video address.</p>}
    </Modal>
  );
}
