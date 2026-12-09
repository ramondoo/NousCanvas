import { Crepe } from '@milkdown/crepe';
import '@milkdown/crepe/theme/common/style.css';
import '@milkdown/crepe/theme/frame.css';

export async function mount(root, markdown, onChange, onUpload) {
  const crepe = new Crepe({
    root,
    defaultValue: markdown || '',
    features: {
      [Crepe.Feature.Latex]: true,
      [Crepe.Feature.TopBar]: true,
      [Crepe.Feature.Toolbar]: true,
      [Crepe.Feature.ImageBlock]: true
    },
    featureConfigs: {
      [Crepe.Feature.ImageBlock]: {
        onUpload: onUpload
      }
    }
  });
  crepe.on((listener) => {
    listener.markdownUpdated((_ctx, md) => {
      if (onChange) onChange(md);
    });
  });
  await crepe.create();
  return {
    getMarkdown: () => { try { return crepe.getMarkdown(); } catch (e) { return markdown || ''; } },
    destroy: () => { try { crepe.destroy(); } catch (e) {} }
  };
}
