import type { EditorWorkspace, LoadedText, SaveSnapshot, TextEncoding } from "../models/editor.ts";
import { closeEditorWorkspace, listEditorFiles, readEditorText, saveEditorText, inspectEditorFile, readEditorImage, readEditorPdf, EditorFileError } from "../services/editorService.ts";
import { fileIdentityKey } from "./documentRegistry.ts";

const services = { close: closeEditorWorkspace, list: listEditorFiles, read: readEditorText, save: saveEditorText, inspect: inspectEditorFile };
type EditorIO = typeof services & { image?: typeof readEditorImage; pdf?: typeof readEditorPdf };

/** A provider is bound to an opaque Rust workspace, never to arbitrary caller-supplied profiles. */
export class EditorFileProvider {
  readonly workspace: EditorWorkspace;
  private io: EditorIO;
  private closed = false;
  private images = new Map<string, { image: Awaited<ReturnType<typeof readEditorImage>>; expires: number }>();
  private imageRequests = new Map<string, Promise<Awaited<ReturnType<typeof readEditorImage>>>>();
  private imageBytes = 0;
  cachedImage(path: string) {
    this.ensureOpen();
    const cached = this.images.get(path);
    if (!cached) return undefined;
    if (cached.expires <= Date.now()) { this.images.delete(path); this.imageBytes -= cached.image.dataUrl.length * 2; return undefined; }
    this.images.delete(path); this.images.set(path, cached);
    return cached.image;
  }
  invalidateImages() { this.images.clear(); this.imageBytes = 0; }
  constructor(workspace: EditorWorkspace, io: EditorIO = services) { this.workspace = workspace; this.io = io; }

  async pdf(path: string) {
    this.ensureOpen();
    const bytes = await (this.io.pdf ?? readEditorPdf)(this.workspace.id, path);
    this.ensureOpen();
    // The PDF worker takes ownership of the buffer, so never cache or share it.
    return new Uint8Array(bytes);
  }

  async list(path: string) { this.ensureOpen(); const listing = await this.io.list(this.workspace.id, path); this.ensureOpen(); return listing; }
  async image(path: string, refresh = false) {
    this.ensureOpen();
    if (!refresh) { const cached = this.cachedImage(path); if (cached) return cached; }
    const pending = this.imageRequests.get(path);
    if (pending) return pending;
    const request = (async () => {
      const image = await (this.io.image ?? readEditorImage)(this.workspace.id, path);
      this.ensureOpen();
      const previous = this.images.get(path);
      if (previous) { this.images.delete(path); this.imageBytes -= previous.image.dataUrl.length * 2; }
      const size = image.dataUrl.length * 2;
      // Scope, entry and memory bounds also cover large base64 responses.
      if (size <= 32 * 1024 * 1024) {
        this.images.set(path, { image, expires: Date.now() + 30_000 }); this.imageBytes += size;
        while (this.images.size > 4 || this.imageBytes > 32 * 1024 * 1024) {
          const oldest = this.images.keys().next().value!;
          this.imageBytes -= this.images.get(oldest)!.image.dataUrl.length * 2; this.images.delete(oldest);
        }
      }
      return image;
    })();
    this.imageRequests.set(path, request);
    try { return await request; }
    finally { if (this.imageRequests.get(path) === request) this.imageRequests.delete(path); }
  }
  async inspect(path: string) {
    this.ensureOpen();
    const result = await this.io.inspect(this.workspace.id, path);
    this.ensureOpen(); this.ensureSource(result.source); return result;
  }
  async read(path: string, options: { encoding?: TextEncoding; allowLarge?: boolean } = {}): Promise<LoadedText> {
    this.ensureOpen();
    const file = await this.io.read({ workspaceId: this.workspace.id, path, ...options });
    this.ensureOpen(); this.ensureSource(file.source);
    return file;
  }
  async save(snapshot: SaveSnapshot, options: { allowNonAtomic?: boolean } = {}) {
    this.ensureOpen(); this.ensureSource(snapshot.source);
    const { source: _, ...request } = snapshot;
    const result = await this.io.save({ ...request, workspaceId: this.workspace.id, ...options });
    this.ensureOpen(); this.ensureSource(result.source);
    return result;
  }
  async close() {
    if (this.closed) return;
    await this.io.close(this.workspace.id);
    this.closed = true; this.invalidateImages(); this.imageRequests.clear();
  }
  private ensureSource(source: EditorWorkspace["source"]) {
    if (fileIdentityKey({ source, path: "" }) !== fileIdentityKey({ source: this.workspace.source, path: "" })) {
      throw new EditorFileError("editor_source_mismatch", "文件来源不属于此编辑工作区。");
    }
  }
  private ensureOpen() {
    if (this.closed) throw new EditorFileError("editor_workspace_unavailable", "编辑工作区已关闭。");
  }
}
