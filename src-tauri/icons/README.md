# Duo SSH application icon

“折光终端 / Folded Light” reduces the SSH identity to two forms: a folded
liquid-glass chevron and a short cursor. Cloud white and muted ice blue keep
the palette simple; broad highlights, a twisted inner fold and soft shadows
provide depth with a slight cartoon softness.

The artwork was generated with the built-in imagegen tool. The transparent
master is [`public/icon.png`](../../public/icon.png), used by the title bar,
About view and browser favicon. The visible tile is 1039 × 1046px on a
1254px canvas at 50% alpha, about 83% canvas coverage. Desktop padding is
already included; do not apply the previous additional padding step.

Regenerate all existing platform variants:

```sh
pnpm tauri icon public/icon.png --output src-tauri/icons
```

The separate RDP worker icon remains a distinct identity. Rebuild the native
application to embed macOS / Windows resources; frontend reloads do not replace
installed application icons or clear operating-system icon caches.

## Generation prompt

Use case: logo-brand. Design one exceptionally beautiful, simple, iconic desktop app icon for Duo SSH, a remote terminal tool. NEW CONCEPT: a single bold terminal chevron > sculpted as a folded flowing wing of thick blue-tinted liquid glass, and one short rounded horizontal cursor below and to its right. Exactly TWO visual elements, immediately recognizable as a >_ shell prompt. The chevron is one continuous elegant folded solid, with a surprising smooth twisted inner fold catching the light, a strong clean silhouette and a friendly gently rounded sculptural shape. Sophisticated minimal 3D design with slight stylized cartoon softness. No window frame, no server, no arch, no cables, no badge or extra symbol. Restrained two-color palette only: matte warm-cloud WHITE tile and low-saturation STEEL BLUE glass symbol with icy white highlights. The symbol must be visibly blue, clearly separated from the white tile; medium blue faces, deeper blue-gray sidewalls, broad clean white highlights and subtle optical refraction. Tactile transparent depth, beautifully controlled glass edges, soft contact shadow, generous negative space, no busy reflections. Bright airy precise premium technical feeling. Strong central composition, near frontal view, chevron and cursor together fill 58-62% of canvas. White rounded-square tile occupies 82% of square canvas with consistent substantial genuine transparent outer margins, sized appropriately for macOS Dock alongside other apps. Do not crop. Crisp polished silhouette. Excellent legibility at 32px. No black, no gold, no purple, no saturated cyan, no rainbow, no neon, no text or letters beyond the iconic >_ symbol, no decoration, no sparkle, no tiny details, no outline frame, no marketing mockup. Single finished square icon only.

## Verification

- Tauri generated the platform resources successfully.
- Browser-rendered light / dark previews were visually inspected at 256px and
  16 / 32 / 64px. The two-part terminal silhouette remains identifiable; fine
  glass reflections merge at the smallest size.
- TypeScript checking and the production build passed. Vite reports the
  existing large-chunk advisory.
- Native installed Dock / taskbar appearance has not been verified.

