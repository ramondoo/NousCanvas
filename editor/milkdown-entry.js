import { Editor, rootCtx, defaultValueCtx } from '@milkdown/core';
import { commonmark } from '@milkdown/preset-commonmark';
import { listener, listenerCtx } from '@milkdown/plugin-listener';

export async function mount(root, markdown, onChange) {
  let current = markdown || '';
  const editor = await Editor.make()
    .config((ctx) => {
      ctx.set(rootCtx, root);
      ctx.set(defaultValueCtx, current);
      ctx.get(listenerCtx).markdownUpdated((_ctx, md) => {
        current = md;
        if (onChange) onChange(md);
      });
    })
    .use(commonmark)
    .use(listener)
    .create();
  return {
    getMarkdown: () => current,
    destroy: () => { try { editor.destroy(); } catch (e) {} }
  };
}
