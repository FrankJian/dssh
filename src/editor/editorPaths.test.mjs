import test from 'node:test';
import assert from 'node:assert/strict';
import { editorBaseName, editorContextMenuCanCreate, editorCreateNameError, editorCreationParent, editorParentPath, editorPathBreadcrumbs, editorWithinRoot, canReuseEditorWorkspace } from './editorPaths.ts';
test('editor navigation preserves literal POSIX backslashes, Windows roots and path component boundaries', () => {
 const local = { kind: 'local' }; const remote = { kind: 'sftp', profileId: 'host' };
 assert.equal(editorBaseName(remote, '/root/f\\name.ts'), 'f\\name.ts'); assert.equal(editorBaseName(local, '/tmp/f\\name.ts'), 'f\\name.ts');
 assert.equal(editorBaseName(local, 'C:\\root\\name.ts'), 'name.ts'); assert.equal(editorParentPath(remote, '/root/f\\name.ts'), '/root');
 assert.equal(editorWithinRoot(remote, '/root\\literal/file', '/root\\literal'), true); assert.equal(editorWithinRoot(remote, '/root/other', '/root\\literal'), false);
 assert.equal(editorWithinRoot(local, 'C:/root/name.ts', 'C:\\root'), true); assert.equal(editorWithinRoot(local, '\\\\server\\share\\name.ts', '\\\\server\\share\\'), true);
 assert.equal(editorWithinRoot(remote, '/rootish/file', '/root'), false); assert.equal(editorWithinRoot(remote, '/Root/file', '/root'), false);
});

test('session directory context never reuses a folderless file or another source workspace', () => {
 const source = { kind: 'sftp', profileId: 'host' }; const path = '/root/nested/file.txt';
 const standalone = { id: 'one', source, rootPath: null, initialFile: path };
 assert.equal(canReuseEditorWorkspace(standalone, source, path), true);
 assert.equal(canReuseEditorWorkspace(standalone, source, path, '/root'), false);
 const folder = { ...standalone, rootPath: '/root', initialFile: null };
 assert.equal(canReuseEditorWorkspace(folder, source, path, '/root'), true);
 assert.equal(canReuseEditorWorkspace(folder, source, path, '/root/nested'), false);
 assert.equal(canReuseEditorWorkspace(folder, { kind: 'sftp', profileId: 'other' }, path, '/root'), false);
 assert.equal(canReuseEditorWorkspace(folder, { kind: 'local' }, path, '/root'), false);
 assert.equal(canReuseEditorWorkspace(folder, source, '/rootish/file.txt', '/root'), false);
});

test('new files and folders use one selected directory or the current root', () => {
 const directory = { path: '/root/src', isDir: true, isSymlink: false };
 const otherDirectory = { path: '/root/tests', isDir: true, isSymlink: false };
 const file = { path: '/root/src/main.ts', isDir: false, isSymlink: false };
 const linkedDirectory = { path: '/root/linked', isDir: true, isSymlink: true };
 assert.equal(editorCreationParent('/root', []), '/root');
 assert.equal(editorCreationParent('/root', [file]), '/root');
 assert.equal(editorCreationParent('/root', [directory]), '/root/src');
 assert.equal(editorCreationParent('/root', [directory, file]), '/root/src');
 assert.equal(editorCreationParent('/root', [directory, otherDirectory]), '/root');
 assert.equal(editorCreationParent('/root', [linkedDirectory]), '/root');
 assert.equal(editorCreationParent('/root', [file], directory), '/root/src');
 assert.equal(editorCreationParent('/root', [file], file), '/root');
 assert.equal(editorCreationParent('/root', [linkedDirectory], linkedDirectory), '/root');
});

test('inline creation trims names and rejects empty path-like values', () => {
  assert.equal(editorCreateNameError('  notes.md  '), null);
  assert.equal(editorCreateNameError('   '), '请输入名称。');
  assert.equal(editorCreateNameError('.'), '名称不能为 . 或 ..。');
  assert.equal(editorCreateNameError('..'), '名称不能为 . 或 ..。');
  assert.equal(editorCreateNameError('src/notes.md'), '名称不能包含路径分隔符。');
  assert.equal(editorCreateNameError('src\\notes.md'), '名称不能包含路径分隔符。');
});

test('file and symlink context menus omit creation while directories and blank areas keep it', () => {
  assert.equal(editorContextMenuCanCreate(), true);
  assert.equal(editorContextMenuCanCreate({ isDir: true, isSymlink: false }), true);
  assert.equal(editorContextMenuCanCreate({ isDir: false, isSymlink: false }), false);
  assert.equal(editorContextMenuCanCreate({ isDir: true, isSymlink: true }), false);
});

test('root breadcrumbs include POSIX, drive, UNC and literal remote paths', () => {
  assert.deepEqual(editorPathBreadcrumbs({ kind: 'sftp', profileId: 'host' }, '/home/j3xie/'), [
    { path: '/', label: '/' }, { path: '/home', label: 'home' }, { path: '/home/j3xie', label: 'j3xie' },
  ]);
  assert.deepEqual(editorPathBreadcrumbs({ kind: 'local' }, 'C:/Users/j3xie'), [
    { path: 'C:\\', label: 'C:' }, { path: 'C:\\Users', label: 'Users' }, { path: 'C:\\Users\\j3xie', label: 'j3xie' },
  ]);
  assert.deepEqual(editorPathBreadcrumbs({ kind: 'local' }, '\\\\server\\share\\work'), [
    { path: '\\\\server\\share', label: '\\\\server\\share' }, { path: '\\\\server\\share\\work', label: 'work' },
  ]);
  assert.deepEqual(editorPathBreadcrumbs({ kind: 'sftp', profileId: 'host' }, '/root/f\\name'), [
    { path: '/', label: '/' }, { path: '/root', label: 'root' }, { path: '/root/f\\name', label: 'f\\name' },
  ]);
});
