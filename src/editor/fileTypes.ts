export const isEditorImage = (path: string) => /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(path);
export const isEditorPdf = (path: string) => /\.pdf$/i.test(path);

export function previewId(path: string) {
  return isEditorPdf(path) ? `pdf:${path}` : isEditorImage(path) ? `image:${path}` : null;
}

export function previewPathForId(id: string | null) {
  if (id?.startsWith("pdf:")) return id.slice(4);
  return id?.startsWith("image:") ? id.slice(6) : null;
}
