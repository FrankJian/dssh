import { join } from "node:path";

export function adaptFirstFrame(sdl, adapt) {
  const header = join(sdl, "sdl_context.hpp");
  const context = join(sdl, "sdl_context.cpp");
  adapt(header, "#include <atomic>", '#include <atomic>\n#include "dssh_first_frame.hpp"');
  adapt(header, "std::atomic<bool> _connected = false;", `std::atomic<bool> _connected = false;
    DsshFirstFrame _firstFrame;`);
  adapt(header, "bool isConnected() const;", `bool isConnected() const;
    void firstFrameTick();`);
  adapt(context, "sdl->setConnected(true);", `#ifdef _WIN32
    sdl->_firstFrame.start(SDL_GetTicks());
#endif
    sdl->setConnected(true);`);
  adapt(context, "sdl->setConnected(false);", `{
        std::unique_lock frameLock(sdl->_critical);
        sdl->setConnected(false);
        sdl->_firstFrame.stop();
    }`);
  adapt(context, "sdl->push(std::move(rects));", `if (sdl->_firstFrame.active()) sdl->_firstFrame.received();
    sdl->push(std::move(rects));`);

  // The regular 50ms SDL wait and the busy event path both sample visibility.
  adapt(join(sdl, "sdl_freerdp.cpp"), "dssh_chrome_tick();",
    "dssh_chrome_tick(); sdl->firstFrameTick();", 2);
  adapt(context, "bool SdlContext::drawToWindow(", `void SdlContext::firstFrameTick()
{
    if (!_firstFrame.active() || !isConnected()) return;
    std::unique_lock frameLock(_critical);
    if (!isConnected()) return;
    auto* window = getFirstWindow();
    const bool visible = window && !dssh_desktop_locked() && !context()->gdi->suppressOutput &&
        !(SDL_GetWindowFlags(window->window()) & (SDL_WINDOW_HIDDEN | SDL_WINDOW_MINIMIZED));
    frameLock.unlock();
    if (_firstFrame.takeRepaint(visible))
        std::ignore = drawToWindow(*window);
}

bool SdlContext::drawToWindow(`);
  // Hold the existing primary-surface lock from connection check to present.
  adapt(context, "if (!isConnected())\n\t\treturn true;\n\n\tauto gdi = context()->gdi;",
    "std::unique_lock frameLock(_critical);\n    if (!isConnected()) return true;\n    auto gdi = context()->gdi;");
  adapt(context, "std::unique_lock lock(_critical);\n\tauto surface = _primary.get();",
    "auto surface = _primary.get();\n    const bool hadUpdate = _firstFrame.decoded();\n    static const std::vector<SDL_Rect> fullFrame;");
  // A failed upload must not abort the SDL loop before the bounded retry.
  // Keep the original failure path once startup has finished.
  for (const placement of ["_localScale, {0, 0}", "{1, 1}, offset"]) {
    const draw = `if (!window.drawDesktopFrame(surface, ${placement}, rects))`;
    const initialDraw = draw.replace(", rects)", ", hadUpdate ? fullFrame : rects)");
    adapt(context, `${draw}\n\t\t\treturn false;`, `${initialDraw} return _firstFrame.active();`);
  }
  adapt(context, "window.updateSurface();", `#ifdef _WIN32
    _firstFrame.presented(hadUpdate, window.presentDesktopFrame());
#else
    window.updateSurface();
#endif`);

  adapt(context, "const DWORD status = WaitForMultipleObjects(nCount, handles, FALSE, INFINITE);",
    `DWORD waitMs = INFINITE;
    if (_firstFrame.active()) {
        auto* ctx = context();
        const bool allowed = !dssh_desktop_locked() &&
            !freerdp_shall_disconnect_context(ctx);
        waitMs = _firstFrame.beforeWait(SDL_GetTicks(), allowed,
            freerdp_settings_get_bool(ctx->settings, FreeRDP_RefreshRect), [ctx]() {
                const auto w = freerdp_settings_get_uint32(ctx->settings, FreeRDP_DesktopWidth);
                const auto h = freerdp_settings_get_uint32(ctx->settings, FreeRDP_DesktopHeight);
                if (!w || !h || w > UINT16_MAX || h > UINT16_MAX || !ctx->update->RefreshRect) return;
                const RECTANGLE_16 desktop{0, 0, static_cast<UINT16>(w - 1), static_cast<UINT16>(h - 1)};
                std::ignore = ctx->update->RefreshRect(ctx, 1, &desktop);
            });
    }
    const DWORD status = WaitForMultipleObjects(nCount, handles, FALSE, waitMs);
    if (status == WAIT_TIMEOUT) continue;`);
}
