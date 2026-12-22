import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';

// A separate runtime per OS ensures platform detection is exercised as shipped.
for (const platform of ['Macintosh', 'Windows NT']) {
  test(`${platform}: bindings, shell handoff and workspace dispatch`, () => {
    const result = spawnSync(process.execPath, ['--experimental-strip-types', '--input-type=module', '-e', `
      import assert from 'node:assert/strict';
      Object.defineProperty(globalThis, 'navigator', { value: { userAgent: ${JSON.stringify(platform)} } });
      const data = new Map();
      globalThis.localStorage = {
        getItem: key => data.get(key) ?? null,
        setItem: (key, value) => data.set(key, value),
        removeItem: key => data.delete(key),
      };
      const s = await import(${JSON.stringify(new URL('./shortcuts.ts', import.meta.url).href)});
      const mac = ${platform === 'Macintosh'};
      function key(id, extra = {}) {
        const b = s.getShortcutBinding(id);
        return { key: b.key, ctrlKey: Boolean(b.control || (b.primary && !mac)), metaKey: b.primary && mac,
          shiftKey: b.shift, altKey: b.alt, repeat: false, isComposing: false, defaultPrevented: false, ...extra };
      }
      assert.equal(s.getShortcutDefinitions().length, 45);
      for (const def of s.getShortcutDefinitions()) {
        assert.equal(s.findShortcutConflict(def.id, def.defaultBinding), null, def.id);
        if (def.input === 'key') assert(s.matchesShortcut(key(def.id), def.id));
      }
      for (const id of s.EDITOR_SHORTCUT_IDS) {
        assert.equal(s.resolveEditorShortcut(key(id), [id]), id);
        assert.equal(s.resolveEditorShortcut(key(id), []), null);
        assert.equal(s.resolveEditorShortcut(key(id), [id], {blocked:true}), null);
        for (const field of ['repeat', 'isComposing', 'defaultPrevented']) assert.equal(s.resolveEditorShortcut(key(id, {[field]:true}), [id]), null);
        assert.equal(s.isAppShortcut(key(id)), false, 'editor bindings must remain shell input outside editors');
      }
      assert.equal(s.DATABASE_SHORTCUT_IDS.length, 6);
      for (const id of s.DATABASE_SHORTCUT_IDS) {
        assert.equal(s.getShortcutBinding(id).primary, true, id);
        assert.equal(s.resolveDatabaseShortcut(key(id), [id]), id);
        assert.equal(s.resolveDatabaseShortcut(key(id), []), null);
        assert.equal(s.resolveDatabaseShortcut(key(id), [id], {blocked:true}), null);
        for (const field of ['repeat', 'isComposing', 'defaultPrevented']) assert.equal(s.resolveDatabaseShortcut(key(id, {[field]:true}), [id]), null);
        assert.equal(s.isAppShortcut(key(id)), false, 'database bindings stay out of shell dispatch');
      }
      assert(s.isDatabaseShortcut(key('databaseRun')));
      assert(s.isDatabaseShortcut(key('databaseCancel')));
      assert(!s.isDatabaseShortcut({key:'c', ctrlKey:true, metaKey:false, altKey:false, shiftKey:false}));
      assert.equal(s.resolveDatabaseShortcut(key('databaseRun', {ctrlKey:!mac, metaKey:mac, altKey:true}), ['databaseRun']), null);
      assert.equal(s.resolveDatabaseShortcut(key('databaseCancel', {shiftKey:true}), ['databaseCancel']), null);
      assert.equal(s.resolveEditorShortcut(key('editorSave'), ['editorSave'], {editing:true}), null);
      assert.equal(s.resolveEditorShortcut(key('editorQuickOpen'), ['editorQuickOpen'], {editing:true}), 'editorQuickOpen');
            for (const id of s.ACTION_SHORTCUT_IDS) {
        assert(s.isAppShortcut(key(id)), id + ' must not reach shell');
        assert.equal(s.resolveActionShortcut(key(id), [id]), id);
        assert.equal(s.resolveActionShortcut(key(id), []), null);
        assert.equal(s.resolveActionShortcut(key(id), [id], { blocked:true }), null);
        for (const field of ['repeat', 'isComposing', 'defaultPrevented']) {
          assert.equal(s.resolveActionShortcut(key(id, { [field]:true }), [id]), null);
        }
      }
      for (const id of ['splitHorizontal','splitVertical','closePane','closeTab','nextTab','newLocalTerminal']) {
        assert.equal(s.resolveActionShortcut(key(id), [id], {editing:true}), null);
      }
      assert.equal(s.resolveActionShortcut(key('focusTerminal'), ['focusTerminal'], {editing:true}), 'focusTerminal');
      assert(!s.isAppShortcut({key:'c', ctrlKey:true, metaKey:false, altKey:false, shiftKey:false}));
      assert(!s.isAppShortcut({key:'d', ctrlKey:true, metaKey:false, altKey:false, shiftKey:false}));
      assert(!s.matchesShortcut(key('splitHorizontal', {ctrlKey:true, metaKey:true}), 'splitHorizontal'));
      assert(!s.matchesShortcut(key('splitHorizontal', {isComposing:true}), 'splitHorizontal'));
      // Existing overrides survive the expanded registry and still reach the app.
      const custom = {primary:true, shift:true, alt:false, key:'y'};
      s.setShortcutBinding('splitHorizontal', custom);
      assert(s.isAppShortcut(key('splitHorizontal')));
      assert.equal(s.resolveActionShortcut(key('splitHorizontal'), ['splitHorizontal']), 'splitHorizontal');
      assert.equal(s.findShortcutConflict('splitVertical', custom).id, 'splitHorizontal');
      assert.equal(s.getShortcutBinding('commandPalette').key, 'k');
      s.resetShortcutBinding('splitHorizontal');
      assert.equal(s.getShortcutBinding('splitHorizontal').key, 'e');
      // Old customized terminal actions win over newly introduced defaults.
      s.setShortcutBinding('copyTerminalSelection', s.getShortcutBinding('splitHorizontal'));
      assert(!s.matchesShortcut(key('splitHorizontal'), 'splitHorizontal'));
      assert(s.matchesShortcut(key('splitHorizontal'), 'copyTerminalSelection'));
      assert(!s.isAppShortcut(key('splitHorizontal')));
      s.resetShortcutBinding('copyTerminalSelection');
      for (const [id, arrow] of [['nextTab','ArrowRight'], ['previousTab','ArrowLeft']]) {
        const event = {...key(id), key:arrow, ctrlKey:true, metaKey:false, altKey:false};
        assert(s.matchesShortcut(event, id));
        assert.equal(s.resolveActionShortcut(event, [id]), id);
        assert.equal(s.resolveActionShortcut({...event, shiftKey:false}, [id]), null);
        assert.equal(s.resolveActionShortcut({...event, altKey:true}, [id]), null);
        if (mac) assert(!s.matchesShortcut({...event, ctrlKey:false, metaKey:true}, id));
        const old = {...event, key:id === 'nextTab' ? 'ArrowDown' : 'ArrowUp', ctrlKey:!mac, metaKey:mac, altKey:true};
        assert(!s.matchesShortcut(old, id));
        const custom = {primary:true, key:'y', shift:true, alt:true};
        s.setShortcutBinding(id, custom);
        assert(!s.matchesShortcut(event, id));
        assert(s.matchesShortcut(key(id), id));
        s.resetShortcutBinding(id);
        assert(s.matchesShortcut(event, id));
        s.setShortcutBinding('copyTerminalSelection', {primary:!mac, control:mac, key:arrow, shift:true, alt:false});
        assert(!s.matchesShortcut(event, id));
        assert(s.matchesShortcut(event, 'copyTerminalSelection'));
        s.resetShortcutBinding('copyTerminalSelection');
      }
      // Control is distinct from Command on macOS and equivalent to primary on Windows.
      const control = {primary:false, control:true, shift:false, alt:false, key:'ArrowLeft'};
      const controlEvent = {...key('previousTab'), key:'ArrowLeft', ctrlKey:true, metaKey:false, altKey:false, shiftKey:false};
      const recorded = s.bindingFromKeyboardEvent(controlEvent);
      assert.equal(recorded.primary, !mac);
      assert.equal(Boolean(recorded.control), mac);
      s.setShortcutBinding('previousTab', recorded);
      assert.deepEqual(s.getShortcutBinding('previousTab'), recorded);
      assert(s.matchesShortcut(controlEvent, 'previousTab'));
      assert(!s.matchesShortcut({...controlEvent, metaKey:true}, 'previousTab'));
      assert.equal(s.formatShortcut(control), mac ? '⌃ ←' : 'Ctrl + ←');
      assert.equal(s.findShortcutConflict('splitHorizontal', control).id, 'previousTab');
      const primaryLeft = {...control, primary:true, control:false};
      assert.equal(s.findShortcutConflict('splitHorizontal', primaryLeft)?.id ?? null, mac ? null : 'previousTab');
      if (mac) {
        const both = {...controlEvent, metaKey:true};
        s.setShortcutBinding('previousTab', s.bindingFromKeyboardEvent(both));
        assert(s.matchesShortcut(both, 'previousTab'));
        assert(!s.matchesShortcut(controlEvent, 'previousTab'));
        assert.equal(s.formatShortcut(s.getShortcutBinding('previousTab')), '⌃ ⌘ ←');
        assert(s.matchesWheelShortcut(controlEvent, "adjustTerminalFontWheel"));
        assert(s.matchesWheelShortcut({...controlEvent, ctrlKey:false, metaKey:true}, "adjustTerminalFontWheel"));
        s.setShortcutBinding("adjustTerminalFontWheel", {primary:true, key:"Wheel", shift:true, alt:false});
        assert(!s.matchesWheelShortcut(controlEvent, "adjustTerminalFontWheel"));
        const wheel = s.bindingFromWheelEvent({...controlEvent});
        assert.equal(wheel.control, true);
        s.setShortcutBinding('adjustTerminalFontWheel', wheel);
        assert(s.matchesWheelShortcut(controlEvent, 'adjustTerminalFontWheel'));
        s.resetShortcutBinding('adjustTerminalFontWheel');
      } else {
        assert.equal(s.bindingFromKeyboardEvent({...controlEvent, metaKey:true}), null);
      }
      s.resetShortcutBinding('previousTab');
      const legacy = {primary:true, shift:false, alt:true, key:'ArrowUp'};
      s.setShortcutBinding('previousTab', legacy);
      assert.deepEqual(s.getShortcutBinding('previousTab'), legacy);
      assert(s.matchesShortcut(key('previousTab'), 'previousTab'));
      s.resetShortcutBinding('previousTab');
      data.set('dssh.shortcuts.v1', JSON.stringify({previousTab:{...control, control:'true'}}));
      assert.notEqual(s.getShortcutBinding('previousTab').control, 'true');
      data.clear();
      // Native editor accelerators use the same physical modifier interpretation.
      const {nativeMenuModel} = await import(${JSON.stringify(new URL('../editor/nativeMenu.ts', import.meta.url).href)});
      s.setShortcutBinding('editorSave', {...control, key:'s'});
      const native = nativeMenuModel([{id:'file',label:'文件',items:[{id:'save',label:'保存',run(){}}]}], false);
      assert.equal(native.menus[0].children[0].accelerator, 'Ctrl+S');
      s.resetShortcutBinding('editorSave');
      assert.equal(s.cycleItem(['a','b','c'], 'c', 1), 'a');
      assert.equal(s.cycleItem(['a','b','c'], 'a', -1), 'c');
      assert.equal(s.cycleItem(['a','b','c'], null, -1), 'c');
      assert.equal(s.cycleItem([], null, 1), null);
    `], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr || result.stdout);
  });
}
