import { test, expect } from "@playwright/test";

async function mount(page, gpu = false, isLocalShell = false) {
  await page.goto("/tests/terminal/index.html");
  await page.evaluate(async ({ gpuAcceleration, isLocalShell }) => {
    await import("/src/theme/global.css");
    const { loadTerminalAddons } = await import("/src/terminal/terminalAddonLoader.ts");
    await loadTerminalAddons();
    const { acquireTerminal } = await import("/src/terminal/terminalRegistry.ts");
    const pane = document.querySelector(".terminal-view");
    const handle = acquireTerminal({ sessionId: "display", transparent: false, isLocalShell });
    const term = handle.terminal;
    const sizes = [], fonts = [], keys = [], data = [];
    const props = {
      gpuAcceleration, fontSize: 13,
      onFontSizeChange(size) {
        fonts.push(size);
        props.fontSize = size;
        handle.update(props);
      },
      onData: value => { data.push(value); },
      onResize: size => { sizes.push(size); },
      onKey: event => { keys.push(event.key); return false; },
    };
    handle.update(props);
    handle.attach(pane, true);
    const initial = term.cols;
    const write = text => new Promise(resolve => term.write(text, resolve));
    const wheel = (deltaY, modifiers = { ctrlKey: true }) => {
      const target = pane.querySelector(".xterm-screen");
      return !target.dispatchEvent(new WheelEvent("wheel", {
        bubbles: true, cancelable: true, deltaY, ...modifiers,
      }));
    };
    Object.assign(window, { term, pane, handle, initial, sizes, data, keys, fonts, write, wheel });
    await write("输出\r\n".repeat(100) + "A中文B中文C");
  }, { gpuAcceleration: gpu, isLocalShell });
  await expect.poll(() => page.evaluate(() => window.sizes.length)).toBeGreaterThan(0);
}

test("Windows rapid remount reuses the renderer, then releases it on idle and close", async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, "userAgent", { value: "Windows" }));
  await mount(page, true);
  const gpu = await page.evaluate(() => {
    const screen = term.element.querySelector(".xterm-screen");
    const canvas = screen.querySelector("canvas");
    if (!canvas) return false;
    handle.detach(pane);
    handle.attach(pane, true);
    if (!screen.contains(canvas)) throw new Error("WebGL canvas replaced on immediate return");
    handle.detach(pane);
    return true;
  });
  test.skip(!gpu, "No WebGL renderer available");
  await expect.poll(() => page.evaluate(() => term.element.querySelectorAll(".xterm-screen canvas").length)).toBe(0);
  const result = await page.evaluate(async () => {
    const { releaseTerminal } = await import("/src/terminal/terminalInstances.ts");
    handle.attach(pane, true);
    const screen = term.element.querySelector(".xterm-screen");
    const canvas = screen.querySelector("canvas");
    handle.detach(pane);
    releaseTerminal("display");
    return [Boolean(canvas), screen.contains(canvas)];
  });
  expect(result).toEqual([true, false]);
});

test("ConPTY zoom coalesces redraws and leaves blank footer rows out of history", async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, "userAgent", { value: "Windows" }));
  await mount(page, false, true);
  await page.evaluate(async () => {
    term.options.scrollback = 32;
    await write("\x1b[2J\x1b[H\x1b[?25l");
    window.historyLines = () => Array.from({ length: term.buffer.active.baseY },
      (_, row) => term.buffer.active.getLine(row).translateToString(true));
    window.originalHistory = historyLines();
    window.repaint = () => write("\x1b[HClaude Code\r\n" + "─".repeat(term.cols)
      + "\r\n❯\u00a0\x1b[7m \x1b[27m\r\n" + "─".repeat(term.cols)
      + "\r\nauto mode on\x1b[J\x1b[999;999H");
    await repaint();
    sizes.length = 0;
    for (let i = 0; i < 3; i++) {
      wheel(-100);
      await new Promise(resolve => requestAnimationFrame(resolve));
    }
  });
  await expect.poll(() => page.evaluate(() => sizes.length)).toBe(1);
  expect(await page.evaluate(() => fonts)).toEqual([16]);
  const history = await page.evaluate(() => originalHistory);
  expect(history.length).toBe(32);
  expect(await page.evaluate(() => historyLines())).toEqual(history);
  for (const delta of [100, -100, 100, -100]) {
    const count = await page.evaluate(async delta => {
      await repaint();
      wheel(delta);
      return sizes.length;
    }, delta);
    await expect.poll(() => page.evaluate(() => sizes.length)).toBe(count + 1);
    expect(await page.evaluate(() => historyLines())).toEqual(history);
    expect(await page.evaluate(() => term.options.scrollback)).toBe(32);
  }
  expect(await page.evaluate(() => data)).toEqual([]);
});

test("wheel zoom wins over scrollback in both directions and batches a frame", async ({ page }) => {
  await mount(page);
  await page.evaluate(() => wheel(-100));
  await expect.poll(() => page.evaluate(() => fonts)).toEqual([14]);
  await page.evaluate(() => { wheel(100); wheel(100); wheel(0); });
  await expect.poll(() => page.evaluate(() => fonts)).toEqual([14, 12]);
  await page.evaluate(async () => { await write("\x1b[?1000h\x1b[?1006h"); wheel(-100); });
  await expect.poll(() => page.evaluate(() => fonts)).toEqual([14, 12, 13]);
  expect(await page.evaluate(() => data)).toEqual([]);
});

for (const gpu of [false, true]) {
  test(`mixed text, first fit, composition and resize (GPU requested: ${gpu})`, async ({ page }) => {
    await mount(page, gpu);
    expect(await page.evaluate(() => initial === term.cols)).toBe(true);
    await page.evaluate(() => {
      const input = term.textarea;
      input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", keyCode: 229, isComposing: true, bubbles: true }));
      input.dispatchEvent(new CompositionEvent("compositionupdate", { data: "中文", bubbles: true }));
      input.value = "中文";
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", keyCode: 40, isComposing: true, bubbles: true }));
      input.dispatchEvent(new CompositionEvent("compositionend", { data: "中文", bubbles: true }));
    });
    expect(await page.evaluate(() => keys)).toEqual([]);
    await expect.poll(() => page.evaluate(() => data)).toEqual(["中文"]);
    await page.evaluate(() => { pane.style.width = "330px"; document.documentElement.dataset.theme = "light"; });
    await expect.poll(() => page.evaluate(() => term.cols < initial)).toBe(true);
    expect(await page.evaluate(() => {
      const buffer = term.buffer.active;
      const screen = pane.querySelector(".xterm-screen");
      return [buffer.cursorX, buffer.getLine(buffer.baseY + buffer.cursorY).translateToString(true),
        screen.clientWidth <= term.element.clientWidth, screen.clientHeight <= term.element.clientHeight,
        document.activeElement === term.textarea, sizes.length];
    })).toEqual([11, "A中文B中文C", true, true, true, 2]);
  });
}

test("DOM glyphs stay on the cell grid across zoom and remount", async ({ page }) => {
  await mount(page);
  await page.evaluate(() => {
    window.offsets = () => {
      const row = [...pane.querySelectorAll(".xterm-rows > div")].find(el => el.textContent.includes("A中文B中文C"));
      if (!row) return [];
      const cell = pane.querySelector(".xterm-screen").getBoundingClientRect().width / term.cols;
      const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
      const result = [];
      while (walker.nextNode()) {
        const text = walker.currentNode;
        for (let i = 0; i < text.length; i++) {
          if (!"ABC".includes(text.data[i])) continue;
          const range = new Range();
          range.setStart(text, i);
          range.setEnd(text, i + 1);
          result.push(Math.round((range.getBoundingClientRect().left - row.getBoundingClientRect().left) / cell * 10) / 10);
        }
      }
      return result;
    };
  });
  for (const size of [13, 14, 15, 12, 18]) {
    await page.evaluate(size => {
      if (size === 18) handle.detach(pane);
      handle.update({ fontSize: size, gpuAcceleration: false });
      if (size === 18) handle.attach(pane, true);
    }, size);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect.poll(() => page.evaluate(() => offsets())).toEqual([0, 5, 10]);
  }
});

test("DPI changes without a pane resize keep the last row inside the viewport", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "Requires Chrome DevTools Protocol");
  await mount(page, true);
  const session = await page.context().newCDPSession(page);
  for (const deviceScaleFactor of [1.1, 1.25, 1.5, 1.75, 2, 1]) {
    await session.send("Emulation.setDeviceMetricsOverride", {
      width: 1280, height: 720, deviceScaleFactor, mobile: false,
    });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect.poll(() => page.evaluate(() => {
      const screen = pane.querySelector(".xterm-screen");
      const gap = term.element.clientHeight - screen.clientHeight;
      return gap >= 0 && gap < screen.clientHeight / term.rows + 1 &&
        screen.clientWidth <= term.element.clientWidth &&
        term.element.clientWidth - screen.clientWidth < 15 + screen.clientWidth / term.cols;
    })).toBe(true);
  }
});

test("zoom respects limits, ignores horizontal motion and releases ordinary scrolling", async ({ page }) => {
  await mount(page);
  await page.evaluate(() => {
    for (let i = 0; i < 80; i++) wheel(-1);
    wheel(1);
  });
  await expect.poll(() => page.evaluate(() => fonts)).toEqual([31]);
  await page.evaluate(() => {
    for (let i = 0; i < 80; i++) wheel(1);
    wheel(-1);
  });
  await expect.poll(() => page.evaluate(() => fonts)).toEqual([31, 9]);
  await page.evaluate(() => {
    term.scrollToBottom();
    wheel(0, { ctrlKey: true, deltaX: 100 });
  });
  await page.locator(".xterm-screen").hover();
  await page.mouse.wheel(0, -120);
  await expect.poll(() => page.evaluate(() => term.buffer.active.viewportY < term.buffer.active.baseY)).toBe(true);
  expect(await page.evaluate(() => fonts)).toEqual([31, 9]);
});

test("IME preedit replaces history suggestions and commits once after zoom", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "Requires Chrome DevTools Protocol");
  await mount(page);
  await page.evaluate(async () => {
    const completion = await import("/src/terminal/commandCompletion.ts");
    completion.setCommandCompletionEnabled(true);
    completion.recordCommand("echo 中文");
  });
  await page.keyboard.type("e");
  await expect(page.locator(".terminal-completion")).toBeVisible();
  const session = await page.context().newCDPSession(page);
  await session.send("Input.imeSetComposition", { text: "zhong", selectionStart: 5, selectionEnd: 5 });
  const preedit = page.locator(".composition-view");
  await expect(preedit).toBeVisible();
  await expect(page.locator(".terminal-completion")).toBeHidden();
  await page.evaluate(() => wheel(-100));
  await expect(preedit).toHaveCSS("font-size", "14px");
  await session.send("Input.insertText", { text: "中" });
  await expect(preedit).toBeHidden();
  await expect.poll(() => page.evaluate(() => data)).toEqual(["e", "中"]);
});

test("first frame and round-trip zoom paint the same mixed text", async ({ page }) => {
  await mount(page, true);
  await page.evaluate(async () => { await write("\x1b[?25l"); });
  const screen = page.locator(".xterm-screen");
  const before = await screen.screenshot();
  await page.evaluate(() => wheel(-100));
  await expect.poll(() => page.evaluate(() => term.cols < initial)).toBe(true);
  await page.evaluate(() => wheel(100));
  await expect.poll(() => page.evaluate(() => term.cols)).toBe(await page.evaluate(() => initial));
  const after = await screen.screenshot();
  // Compare occupied cells, allowing for different antialiasing in a rebuilt
  // WebGL glyph atlas. The cursor is hidden so only text contributes ink.
  const grids = await page.evaluate(async images => {
    return Promise.all(images.map(async src => {
      const image = new Image();
      image.src = "data:image/png;base64," + src;
      await image.decode();
      const canvas = document.createElement("canvas");
      const w = canvas.width = image.width;
      const h = canvas.height = image.height;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(image, 0, 0);
      const pixels = ctx.getImageData(0, 0, w, h).data;
      const cells = new Uint32Array(term.rows * term.cols);
      const background = pixels[(w - 1) * 4];
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          if (Math.abs(pixels[(y * w + x) * 4] - background) < 40) continue;
          cells[Math.floor(y * term.rows / h) * term.cols + Math.floor(x * term.cols / w)]++;
        }
      }
      return Array.from({ length: term.rows }, (_, row) =>
        Array.from(cells.slice(row * term.cols, (row + 1) * term.cols), n => n >= 3 ? "#" : ".").join("").replace(/\.+$/, ""));
    }));
  }, [before.toString("base64"), after.toString("base64")]);
  expect(grids[0].at(-1)).toBe("###########");
  expect(grids[1]).toEqual(grids[0]);
});

test("preloaded features mount synchronously and retry failed loads", async ({ page }) => {
  await page.goto("/tests/terminal/index.html");
  const result = await page.evaluate(async () => {
    const { lazyFeature } = await import("/src/ui/lazyFeature.tsx");
    const { createRoot, flushSync, createElement } = await import("./react.ts");
    let calls = 0;
    const Feature = lazyFeature("测试", async () => {
      if (++calls === 1) throw new Error("模拟失败");
      return { default: () => "已就绪" };
    });
    await Feature.preload().catch(() => {});
    await Promise.all([Feature.preload(), Feature.preload()]);
    const host = document.querySelector(".terminal-view");
    const root = createRoot(host);
    const render = child => flushSync(() => root.render(child));
    render(createElement(Feature));
    const first = host.textContent;
    render(null);
    render(createElement(Feature));
    return [calls, first, host.textContent];
  });
  expect(result).toEqual([2, "已就绪", "已就绪"]);
});

for (const escape of [false, true]) {
  test(`same-frame history ${escape ? "dismissal" : "selection"} uses the latest prefix`, async ({ page }) => {
    await mount(page);
    await page.evaluate(async escape => {
      const completion = await import("/src/terminal/commandCompletion.ts");
      completion.setCommandCompletionEnabled(true);
      completion.recordCommand("echo hello");
      completion.recordCommand("env");
      term.input("e");
      term.input("c");
      for (const key of escape ? ["Escape"] : ["ArrowDown", "Tab"]) {
        term.textarea.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
      }
      await new Promise(resolve => requestAnimationFrame(resolve));
    }, escape);
    expect(await page.evaluate(() => data)).toEqual(escape ? ["e", "c"] : ["e", "c", "ho hello"]);
    await expect(page.locator(".terminal-completion")).toBeHidden();
  });
}

test("large histories keep input work bounded and stay out of scrollback", async ({ page }) => {
  await mount(page);
  const result = await page.evaluate(async () => {
    const completion = await import("/src/terminal/commandCompletion.ts");
    completion.setCommandCompletionEnabled(true);
    completion.setCommandHistoryLimit(5000);
    localStorage.setItem("dssh.terminal.commandCompletion.history.v2",
      JSON.stringify(Array.from({ length: 5000 }, (_, i) => "echo 示例文件 " + i + (i === 4999 ? " 长命令".repeat(30) : ""))));
    const proto = CanvasRenderingContext2D.prototype;
    const measure = proto.measureText;
    let measurements = 0;
    proto.measureText = function (text) {
      if (text.startsWith("echo 示例文件 ")) measurements++;
      return measure.call(this, text);
    };
    const started = performance.now();
    for (const key of "echo ") term.input(key);
    const elapsed = performance.now() - started;
    const synchronousMeasurements = measurements;
    await new Promise(resolve => requestAnimationFrame(resolve));
    proto.measureText = measure;
    return { measurements, synchronousMeasurements, elapsed };
  });
  console.log("5000 history entries, 5 input events", result);
  const menu = page.locator(".terminal-completion");
  await expect(menu.getByRole("option").first()).toHaveAttribute("aria-setsize", "5000");
  await menu.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await expect(menu.getByRole("option").last()).toContainText("4999");
  expect(await menu.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
  await page.evaluate(() => term.scrollLines(-10));
  await expect(menu).toBeHidden({ timeout: 1000 });
  expect(result.synchronousMeasurements).toBe(0);
  expect(result.measurements).toBe(6);
});

test("preedit stays inside a narrow pane at the last column", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "Requires Chrome DevTools Protocol");
  await mount(page);
  await page.evaluate(async () => { pane.style.width = "330px"; });
  await expect.poll(() => page.evaluate(() => term.cols < initial)).toBe(true);
  await page.evaluate(async () => { await write("\r" + "x".repeat(term.cols - 1)); });
  const session = await page.context().newCDPSession(page);
  await session.send("Input.imeSetComposition", { text: "zhongwen", selectionStart: 8, selectionEnd: 8 });
  const preedit = page.locator(".composition-view");
  await expect(preedit).toBeVisible();
  for (const theme of ["dark", "light"]) {
    await page.evaluate(theme => {
      document.documentElement.dataset.theme = theme;
      document.documentElement.style.setProperty("--accent", "rebeccapurple");
      if (theme === "light") wheel(-100);
    }, theme);
    await expect(preedit).toHaveCSS("font-size", theme === "light" ? "14px" : "13px");
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const box = await preedit.boundingBox();
    const screen = await page.locator(".xterm-screen").boundingBox();
    const anchor = await page.locator(".xterm-helper-textarea").boundingBox();
    expect(Math.abs(anchor.x - box.x)).toBeLessThan(1);
    expect(box.x).toBeGreaterThanOrEqual(screen.x);
    expect(box.x + box.width).toBeLessThanOrEqual(screen.x + screen.width + 1);
    expect(await preedit.evaluate(el => {
      const style = getComputedStyle(el);
      return style.color !== style.backgroundColor && el.clientWidth >= el.scrollWidth;
    })).toBe(true);
  }
});

test("output preserves scrollback position until the next typed character", async ({ page }) => {
  await mount(page);
  const position = await page.evaluate(() => {
    term.scrollLines(-20);
    return term.buffer.active.viewportY;
  });
  await page.evaluate(() => write("\r\n新增输出".repeat(100)));
  expect(await page.evaluate(() => term.buffer.active.viewportY)).toBe(position);
  await page.keyboard.type("a");
  await expect.poll(() => page.evaluate(() => term.buffer.active.viewportY === term.buffer.active.baseY)).toBe(true);
});

for (const gpu of [false, true]) {
  test(`Vim search follows wide text across n and N without selecting it (GPU: ${gpu})`, async ({ page }) => {
    await mount(page, gpu);
    await page.evaluate(async () => {
      document.documentElement.dataset.theme = term.element.querySelector("canvas") ? "light" : "dark";
      window.hit = () => {
        const mark = pane.querySelector(".terminal-search-hit");
        if (!mark) return null;
        const rect = mark.getBoundingClientRect();
        const screen = pane.querySelector(".xterm-screen").getBoundingClientRect();
        return [Math.round((rect.left - screen.left) * term.cols / screen.width),
          Math.round((rect.top - screen.top) * term.rows / screen.height),
          Math.round(rect.width * term.cols / screen.width)];
      };
      await write("\x1b[?1049h\x1b[2J\x1b[Hintro\r\nhello 中文 key here\r\nline 中文 key next");
      term.input("/");
      await write(`\x1b[${term.rows};1H/\x1b[K`);
      term.input("中文");
      await write("中文");
      term.input("\r");
      await write("\r\x1b[?25l\x1b[2;7H\x1b[?25h");
    });
    expect(await page.evaluate(() => hit())).toEqual([6, 1, 4]);
    await page.keyboard.press("n");
    await page.evaluate(() => write("\x1b[3;6H"));
    expect(await page.evaluate(() => hit())).toEqual([5, 2, 4]);
    await page.keyboard.press("N");
    await page.evaluate(() => write(`\x1b[${term.rows};1H?中文    [1/2]\x1b[2;7H`));
    expect(await page.evaluate(() => hit())).toEqual([6, 1, 4]);
    expect(await page.evaluate(() => [term.hasSelection(), data])).toEqual([false, ["/", "中文", "\r", "n", "N"]]);
    await page.evaluate(() => write("\x1b[?1049l"));
    await expect(page.locator(".terminal-search-hit")).toHaveCount(0);
  });
}

test("reverse search, regex fallback, failure and cancellation stay local to alternate screen", async ({ page }) => {
  await mount(page);
  const hit = page.locator(".terminal-search-hit");
  await page.evaluate(async () => {
    window.search = async (pattern, response, key = "\r") => {
      term.input("?");
      await write(`\x1b[${term.rows};1H\x1b[K?${pattern}`);
      term.input(key);
      await write(response);
    };
    await search("file.txt", "\x1b[1;1Hfile.txt\r");
  });
  await expect(hit).toHaveCount(0);
  await page.evaluate(async () => {
    await write("\x1b[?1049h\x1b[2J\x1b[Hfile.txt\r\nnext");
    await search("file.txt", "\x1b[H");
  });
  const columns = () => hit.evaluate(el => Math.round(parseFloat(el.style.width) * term.cols / 100));
  expect(await columns()).toBe(8);
  await page.evaluate(() => search("f.*", "\x1b[H"));
  expect(await columns()).toBe(1);
  await page.keyboard.press("Escape");
  await expect(hit).toHaveCount(0);
  await page.evaluate(() => search("missing", "\r\x1b[KE486: Pattern not found: missing\x1b[H"));
  await expect(hit).toHaveCount(0);
  await page.evaluate(() => search("file", "\x1b[H", "\x1b"));
  await expect(hit).toHaveCount(0);
});

for (const gpu of [false, true]) {
  test(`Vim distinguishes VERSION from other highlighted matches (GPU: ${gpu})`, async ({ page }) => {
    await mount(page, gpu);
    await page.evaluate(async gpu => {
      document.documentElement.dataset.theme = gpu ? "dark" : "light";
      const hit = "\x1b[30;43mVERSION\x1b[0m";
      await write("\x1b[?1049h\x1b[2J\x1b[H" + hit + "=1\r\n获取 " + hit + " and " + hit +
        "\r\nVERSION\r\n\x1b[30;43mstatus VERSION bar\x1b[0m");
      term.input("/");
      await write(`\x1b[${term.rows};1H/VERSION`);
      term.input("\r");
      await write("\x1b[H");
    }, gpu);
    const screen = page.locator(".xterm-screen");
    await expect(page.locator(".terminal-search-hit")).toHaveCount(1);
    // Sample the margin above the glyphs, away from the cursor and outline.
    async function backgrounds() {
      const png = await screen.screenshot();
      return page.evaluate(async src => {
        const image = new Image();
        image.src = "data:image/png;base64," + src;
        await image.decode();
        const canvas = document.createElement("canvas");
        canvas.width = image.width;
        canvas.height = image.height;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(image, 0, 0);
        const sample = (x, y) => Array.from(ctx.getImageData(
          Math.floor((x + 0.5) * image.width / term.cols),
          Math.floor(y * image.height / term.rows) + 1, 1, 1,
        ).data).slice(0, 3);
        return [sample(3, 0), sample(8, 1), sample(20, 1), sample(3, 2), sample(10, 3), sample(25, 4)];
      }, png.toString("base64"));
    }
    const [current, second, third, plain, status, base] = await backgrounds();
    const distance = (a, b) => a.reduce((sum, c, i) => sum + Math.abs(c - b[i]), 0);
    expect(second).toEqual(third);
    expect(plain).toEqual(base);
    expect(distance(second, base)).toBeGreaterThan(0);
    expect(distance(second, base)).toBeLessThan(distance(current, base) / 2);
    await page.keyboard.press("n");
    await page.evaluate(() => write("\x1b[2;6H"));
    const [old, next, other] = await backgrounds();
    expect(old).toEqual(second);
    expect(next).toEqual(current);
    expect(other).toEqual(third);
    await page.keyboard.press("Escape");
    await expect(page.locator(".terminal-search-hit")).toHaveCount(0);
    const restored = await backgrounds();
    expect(restored.slice(0, 3)).toEqual([status, status, status]);
    // Leave with the search decorations still active. A new process drawing
    // plain text at identical coordinates must not inherit any of them.
    await page.evaluate(async () => {
      term.input("/");
      await write(`\x1b[${term.rows};1H/VERSION`);
      term.input("\r");
      await write("\x1b[H");
    });
    await expect(page.locator(".terminal-search-hit")).toHaveCount(1);
    expect((await backgrounds())[1]).toEqual(second);
    await page.evaluate(() => write("\x1b[?1049l\x1b[?1049h\x1b[2J\x1b[HVERSION=1\r\n获取 VERSION and VERSION"));
    await expect(page.locator(".terminal-search-hit")).toHaveCount(0);
    expect((await backgrounds()).slice(0, 3)).toEqual([base, base, base]);
    // A fresh ANSI highlight belongs to Vim, not to a cached client search.
    await page.evaluate(() => write("\x1b[H\x1b[30;43mVERSION\x1b[0m"));
    expect((await backgrounds()).slice(0, 3)).toEqual([status, base, base]);
  });
}

test("long composition shows the newest characters and cancellation sends no input", async ({ page }) => {
  await mount(page);
  await page.evaluate(() => { pane.style.width = "260px"; });
  await expect.poll(() => page.evaluate(() => term.cols < initial)).toBe(true);
  const view = page.locator(".composition-view");
  await page.evaluate(() => {
    term.textarea.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    term.textarea.dispatchEvent(new CompositionEvent("compositionupdate", {
      bubbles: true, data: "zhongwen".repeat(15) + "末尾",
    }));
  });
  await expect(view).toBeVisible();
  await expect.poll(() => view.evaluate(el => el.scrollWidth - el.clientWidth - el.scrollLeft),
    { timeout: 1200 }).toBeLessThan(2);
  await page.evaluate(() => {
    term.textarea.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "" }));
  });
  await expect(view).toBeHidden();
  await page.keyboard.type("a");
  expect(await page.evaluate(() => data)).toEqual(["a"]);
});

test("window events skip unchanged panes and still fit real size changes", async ({ page }) => {
  await mount(page);
  const result = await page.evaluate(async () => {
    const { getTerminalAddons } = await import("/src/terminal/terminalAddonLoader.ts");
    const proto = getTerminalAddons().FitAddon.prototype;
    const fit = proto.fit;
    const settle = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    await settle();
    let fits = 0;
    proto.fit = function () { fits++; return fit.call(this); };
    try {
      for (let i = 0; i < 5; i++) {
        window.dispatchEvent(new Event("resize"));
        await settle();
      }
      const unchanged = fits;
      pane.style.width = "420px";
      window.dispatchEvent(new Event("resize"));
      await settle();
      await settle();
      return [unchanged, fits, term.cols < initial];
    } finally {
      proto.fit = fit;
    }
  });
  expect(result).toEqual([0, 1, true]);
});

test("reconnected SSH screen clears stale TUI and login text", async ({ page }, testInfo) => {
  const { readFileSync } = await import("node:fs");
  const source = readFileSync(new URL("../../src-tauri/src/ssh/session_manager.rs", import.meta.url), "utf8");
  const encoded = source.match(/const TERMINAL_CONNECTION_SCREEN: &str =\s*"([^"]+)"/)[1];
  const boundary = encoded.replace(/\\x([0-9a-f]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
  await mount(page);
  await page.evaluate(async boundary => {
    const { OFFLINE_TERMINAL_MODES } = await import("/src/terminal/terminalRecovery.ts");
    await write("\r\nold-login\r\nold-prompt\x1b[?1049hvim\x1b[2;4r\x1b[?6h\x1b[?25l");
    await write(OFFLINE_TERMINAL_MODES + "\r\n正在重新连接…\r\n");
    await write(boundary + "Last login\r\n[root@host ~]# ");
  }, boundary);
  const screen = () => page.evaluate(() => {
    const b = term.buffer.active;
    return Array.from({ length: term.rows }, (_, i) => b.getLine(b.baseY + i)?.translateToString(true).trimEnd() ?? "");
  });
  await expect.poll(screen).toEqual(expect.arrayContaining(["Last login", "[root@host ~]#"]));
  const lines = await screen();
  expect(lines[0]).toBe("Last login");
  expect(lines[1]).toBe("[root@host ~]#");
  expect(lines.slice(2).every(line => !line)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("reconnected-screen.png") });
});

test("held Backspace accelerates, releases cleanly and leaves TUI input unchanged", async ({ page }) => {
  await mount(page);
  await page.evaluate(() => { data.length = 0; term.focus(); });
  await page.keyboard.down("Backspace");
  await page.waitForTimeout(1050);
  await page.keyboard.down("Backspace");
  await page.waitForTimeout(1050);
  await page.keyboard.down("Backspace");
  await page.keyboard.up("Backspace");
  expect(await page.evaluate(() => data)).toEqual(["\x7f", "\x7f".repeat(3), "\x7f".repeat(10)]);
  await page.keyboard.press("Backspace");
  expect(await page.evaluate(() => data.at(-1))).toBe("\x7f");
  await page.evaluate(async () => { await write("\x1b[?1049h"); data.length = 0; });
  await page.keyboard.down("Backspace");
  await page.waitForTimeout(2100);
  await page.keyboard.down("Backspace");
  await page.keyboard.up("Backspace");
  expect(await page.evaluate(() => data)).toEqual(["\x7f", "\x7f"]);
});

test("switching tabs reports focus only when the remote CLI opts in", async ({ page }) => {
  await mount(page);
  const reports = await page.evaluate(async () => {
    const cycle = async () => {
      term.focus();
      data.length = 0;
      handle.detach(pane);
      handle.attach(pane, true);
      await new Promise(requestAnimationFrame);
      return data.slice();
    };
    const initial = await cycle();
    await write("\x1b[?1004h");
    const enabled = await cycle();
    await write("\x1b[?1004l");
    return [initial, enabled, await cycle()];
  });
  expect(reports).toEqual([[], ["\x1b[O", "\x1b[I"], []]);
});

test("Windows keeps DOM rendering after context loss across rapid tab switches", async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, "userAgent", { value: "Windows" }));
  await mount(page, true);
  const canvas = page.locator(".xterm-screen canvas").first();
  test.skip(!await canvas.count(), "No WebGL renderer available");
  await page.locator(".xterm-screen canvas").evaluateAll(nodes => {
    const surface = nodes.find(node => node.getContext("webgl2"));
    if (!surface) throw new Error("Missing WebGL surface");
    surface.dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
  });
  await expect(canvas).toHaveCount(0, { timeout: 6000 });
  await page.evaluate(async () => {
    for (let i = 0; i < 4; i++) {
      handle.detach(pane);
      handle.attach(pane, true);
      await write("\r\nClaude Code " + i);
    }
  });
  await expect(canvas).toHaveCount(0);
  await expect(page.locator(".xterm-rows")).toContainText("Claude Code 3");
  await expect(page.locator(".xterm-helper-textarea")).toBeFocused();
  await page.evaluate(() => {
    handle.update({ gpuAcceleration: false });
    handle.update({ gpuAcceleration: true });
  });
  await expect(canvas).toHaveCount(1);
});

for (const gpu of [true, false]) {
  test(`Claude Code incremental deletion restores the empty composer (GPU: ${gpu})`, async ({ page }) => {
    await page.addInitScript(() => Object.defineProperty(navigator, "userAgent", { value: "Windows" }));
    await mount(page, gpu, true);
    // Reproduce the cursor movement, inverse space and EL from Claude Code 2.1.358.
    // The CLI input was collected on a macOS PTY, not through real ConPTY.
    await page.evaluate(async () => {
      pane.style.width = "1050px"; pane.style.height = "610px";
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await write("\x1b[?1049h\x1b[?25l\x1b[28;1H❯\u00a0\x1b[7m \x1b[27m\x1b[K\x1b[28;3H");
    });
    if (gpu) await expect(page.locator(".xterm-screen canvas").first()).toBeAttached();
    const clip = await page.evaluate(() => {
      const rect = pane.querySelector(".xterm-screen").getBoundingClientRect();
      return { x: rect.left, y: rect.top + 27 * rect.height / term.rows, width: 100, height: rect.height / term.rows };
    });
    const pixels = async () => {
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      return page.screenshot({ clip });
    };
    const baseline = await pixels();
    for (const input of ["a", "中文", "a中"]) {
      await page.evaluate(async input => {
        await write("\x1b[H\r\x1b[2C\x1b[27B" + input + "\x1b[7m \r\x1b[38C\x1b[2B\x1b[27m\x1b[K\x1b[30;1H");
      }, input);
      expect((await pixels()).equals(baseline)).toBe(false);
      await page.evaluate(async () => {
        await write("\x1b[H\r\x1b[2C\x1b[27B\x1b[7m ");
        await write("\x1b[27m\x1b[K\r\x1b[38C\x1b[2B\x1b[38;5;248m · ← for agents\x1b[39m\x1b[30;1H\x1b[28;3H");
      });
      expect(await page.evaluate(() => term.buffer.active.getLine(27).translateToString(true).trimEnd())).toBe("❯");
      expect((await pixels()).equals(baseline), input).toBe(true);
    }
  });
}

test("Claude Code preedit follows the inverse cursor instead of the footer", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "Requires Chrome DevTools Protocol");
  await mount(page, false, true);
  await page.evaluate(async () => {
    await write("\x1b[?25l\x1b[2J\x1b[3;1H❯\u00a0\x1b[7m \x1b[27m\x1b[4;1H────\x1b[5;1Hauto mode on\x1b[999C");
  });
  const session = await page.context().newCDPSession(page);
  await session.send("Input.imeSetComposition", { text: "ni", selectionStart: 2, selectionEnd: 2 });
  const screen = await page.locator(".xterm-screen").boundingBox();
  const [cols, rows] = await page.evaluate(() => [term.cols, term.rows]);
  async function checkAnchor(x, y) {
    for (const selector of [".composition-view.active", ".xterm-helper-textarea"]) {
      await expect.poll(async () => {
        const box = await page.locator(selector).boundingBox();
        return Math.max(Math.abs(box.x - screen.x - x * screen.width / cols),
          Math.abs(box.y - screen.y - y * screen.height / rows));
      }, { timeout: 1500 }).toBeLessThan(1);
    }
  }
  await checkAnchor(2, 2);
  await page.evaluate(() => write("\x1b[3;3H中文\x1b[7m \x1b[27m\x1b[5;50H"));
  await checkAnchor(6, 2);
  await page.evaluate(() => write("\x1b[3;10H\x1b[7m \x1b[27m\x1b[5;20H"));
  await checkAnchor(19, 4);
  await page.evaluate(() => write("\x1b[3;10H\x1b[K\x1b[?25h\x1b[5;10H"));
  await checkAnchor(9, 4);
  await page.evaluate(() => write("\x1b[?25l\x1b[3;7H\x1b[K\x1b[4;1H  \x1b[7m字\x1b[27m\x1b[5;1H────\x1b[6;50H"));
  await checkAnchor(2, 3);
  await session.send("Input.insertText", { text: "你" });
  await expect.poll(() => page.evaluate(() => data)).toEqual(["你"]);
  await expect(page.locator("[data-ime-caret]")).toHaveCount(0);
});

test("Claude Code immediate Backspace after a Chinese commit keeps the input order", async ({ page }) => {
  await mount(page);
  await page.evaluate(async () => {
    const input = term.textarea;
    input.value = "prefix";
    input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    input.dispatchEvent(new CompositionEvent("compositionupdate", { data: "z", bubbles: true }));
    input.value = "prefixz";
    await new Promise(resolve => setTimeout(resolve, 5));
    input.dispatchEvent(new CompositionEvent("compositionupdate", { data: "中文", bubbles: true }));
    input.value = "prefix中文";
    input.dispatchEvent(new CompositionEvent("compositionend", { data: "中文", bubbles: true }));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", keyCode: 8, bubbles: true, cancelable: true }));
  });
  await expect.poll(() => page.evaluate(() => data), { timeout: 1000 }).toEqual(["中文", "\x7f"]);
});

test("the first view loads the renderer on demand and consumes its saved snapshot", async ({ page }) => {
  const modules = [];
  page.on("request", request => {
    if (new URL(request.url()).pathname.endsWith("/terminal/terminalRegistry.ts")) modules.push(request.url());
  });
  await page.goto("/tests/startup/index.html");
  const open = page.getByRole("button", { name: "首次打开模拟终端" });
  await expect(open).toBeVisible();
  expect(modules).toHaveLength(0);
  await open.click();
  await expect(page.getByLabel("引擎加载状态")).toContainText("快照恢复 true");
  expect(modules).toHaveLength(1);
});

for (const change of ["screen", "hidden"]) {
  test(`Windows idle Claude composer falls back on display handoff (${change})`, async ({ page }) => {
    await page.addInitScript(() => Object.defineProperty(navigator, "userAgent", { value: "Windows" }));
    await mount(page, true, true);
    const canvas = page.locator(".xterm-screen canvas").first();
    test.skip(!await canvas.count(), "No WebGL renderer available");
    await page.evaluate(async () => {
      await write("\x1b[2J\x1b[H\x1b[?25lClaude Code\r\n────────────\r\n❯\u00a0\x1b[7m \x1b[27m\r\n────────────\x1b[999;999H");
      window.originalBase = term.buffer.active.baseY;
      sizes.length = data.length = 0;
      window.dispatchEvent(new Event("blur"));
      window.dispatchEvent(new Event("focus"));
    });
    await expect(canvas).toHaveCount(1);
    await page.evaluate(change => {
      if (change === "screen") {
        Object.defineProperty(screen, "width", { value: screen.width + 120 });
        window.dispatchEvent(new Event("resize"));
      } else {
        Object.defineProperty(document, "hidden", { value: true, configurable: true });
        document.dispatchEvent(new Event("visibilitychange"));
        delete document.hidden;
        document.dispatchEvent(new Event("visibilitychange"));
      }
    }, change);
    await expect(canvas).toHaveCount(0, { timeout: 1000 });
    await expect(page.locator(".xterm-rows")).toContainText("Claude Code");
    expect(await page.evaluate(() => {
      handle.detach(pane);
      handle.attach(pane, true);
      return term.buffer.active.baseY;
    })).toEqual(await page.evaluate(() => originalBase));
    await expect(canvas).toHaveCount(0);
    await page.keyboard.type("a");
    expect(await page.evaluate(() => data)).toEqual(["a"]);
    expect(await page.evaluate(() => sizes.length)).toBeLessThanOrEqual(1);
    await page.evaluate(() => {
      handle.update({ gpuAcceleration: false });
      handle.update({ gpuAcceleration: true });
    });
    await expect(canvas).toHaveCount(1);
  });
}

test("Windows ordinary local prompt keeps its GPU on screen change", async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, "userAgent", { value: "Windows" }));
  await mount(page, true, true);
  const canvas = page.locator(".xterm-screen canvas").first();
  test.skip(!await canvas.count(), "No WebGL renderer available");
  await page.evaluate(() => {
    Object.defineProperty(screen, "width", { value: screen.width + 120 });
    window.dispatchEvent(new Event("resize"));
  });
  await expect(canvas).toHaveCount(1);
});
