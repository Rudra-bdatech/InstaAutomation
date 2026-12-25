import { Node, mergeAttributes, type Editor, type JSONContent } from '@tiptap/core';

export type CalloutKind = 'info' | 'tip' | 'warning';

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    callout: {
      /** Wrap the selection in a coloured box, or unwrap it if it's already that kind. */
      toggleCallout: (kind: CalloutKind) => ReturnType;
    };
    videoEmbed: {
      setVideo: (src: string) => ReturnType;
    };
  }
}

/**
 * Adds a picture or video and puts the cursor on the line under it. Left to itself the editor keeps
 * the new item selected, so the next picture, video or typed letter would replace it.
 */
export function insertBlock(editor: Editor, node: JSONContent, pos?: number) {
  const { selection } = editor.state;
  const at = pos ?? ('node' in selection ? selection.to : null);
  if (at === null) editor.chain().focus().insertContent(node).run();
  else editor.chain().focus().insertContentAt(at, node).run();
  const now = editor.state.selection;
  if (!('node' in now)) return;
  const next = editor.state.doc.nodeAt(now.to);
  if (next?.isTextblock) editor.chain().setTextSelection(now.to + 1).run();
  else editor.chain().insertContentAt(now.to, { type: 'paragraph' }).setTextSelection(now.to + 1).run();
}

/** A coloured note box: `<div data-callout="tip">…</div>`. */
export const Callout = Node.create({
  name: 'callout',
  group: 'block',
  content: 'block+',
  defining: true,
  addAttributes() {
    return {
      kind: {
        default: 'info',
        parseHTML: (el) => el.getAttribute('data-callout') || 'info',
        renderHTML: (attrs) => ({ 'data-callout': attrs.kind }),
      },
    };
  },
  parseHTML() {
    return [{ tag: 'div[data-callout]' }];
  },
  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes), 0];
  },
  addCommands() {
    return {
      toggleCallout:
        (kind) =>
        ({ editor, commands }) => {
          if (editor.isActive('callout', { kind })) return commands.lift('callout');
          if (editor.isActive('callout')) return commands.updateAttributes('callout', { kind });
          return commands.wrapIn('callout', { kind });
        },
    };
  },
});

/** Turns a normal YouTube / Vimeo / Loom link into its embeddable address. */
export function toEmbedUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  const host = url.hostname.replace(/^www\./, '');
  if (host === 'youtu.be') return `https://www.youtube.com/embed/${url.pathname.slice(1)}`;
  if (host === 'youtube.com' || host === 'm.youtube.com') {
    if (url.pathname.startsWith('/embed/')) return `https://www.youtube.com${url.pathname}`;
    const id = url.searchParams.get('v') || url.pathname.match(/^\/shorts\/([\w-]+)/)?.[1];
    return id ? `https://www.youtube.com/embed/${id}` : null;
  }
  if (host === 'vimeo.com') {
    const id = url.pathname.match(/^\/(\d+)/)?.[1];
    return id ? `https://player.vimeo.com/video/${id}` : null;
  }
  if (host === 'player.vimeo.com') return `https://player.vimeo.com${url.pathname}`;
  if (host === 'loom.com') {
    const id = url.pathname.match(/^\/(?:share|embed)\/([\w-]+)/)?.[1];
    return id ? `https://www.loom.com/embed/${id}` : null;
  }
  return null;
}

/** A YouTube, Vimeo or Loom video. */
export const VideoEmbed = Node.create({
  name: 'videoEmbed',
  group: 'block',
  atom: true,
  draggable: true,
  addAttributes() {
    return { src: { default: null } };
  },
  parseHTML() {
    return [{ tag: 'iframe[src]' }];
  },
  renderHTML({ HTMLAttributes }) {
    return ['iframe', mergeAttributes(HTMLAttributes, { allowfullscreen: 'true' })];
  },
  addCommands() {
    return {
      setVideo:
        (src) =>
        ({ commands }) =>
          commands.insertContent({ type: this.name, attrs: { src } }),
    };
  },
});
