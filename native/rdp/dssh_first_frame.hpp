#pragma once
#include <atomic>
#include <cstdint>

// EndPaint is the only evidence of remote updates. Resize and window creation
// can paint a blank primary surface before any updates arrive.
class DsshFirstFrame {
    enum class Phase { inactive, waiting, decoded };
    std::atomic<Phase> phase{Phase::inactive};
    std::atomic<bool> visible{false};
    std::atomic<bool> repaint{false};
    // Deadlines are owned by the connection thread.
    uint64_t started = 0;
    uint32_t next = 0;

public:
    void start(uint64_t now)
    {
        started = now;
        next = 2000;
        visible = false;
        repaint = false;
        phase = Phase::waiting;
    }
    void stop() { phase = Phase::inactive; }
    bool active() const { return phase != Phase::inactive; }
    bool decoded() const { return phase == Phase::decoded; }

    void received()
    {
        auto expected = Phase::waiting;
        phase.compare_exchange_strong(expected, Phase::decoded);
    }

    void presented(bool hadUpdate, bool success)
    {
        if (hadUpdate && success && visible) stop();
    }

    // Called only on the SDL thread. Never show or raise a window for recovery.
    bool takeRepaint(bool canDraw)
    {
        visible = canDraw;
        return repaint.exchange(false) && canDraw && decoded();
    }

    // Check before every network wait, including when events arrive continuously.
    // The timeout also wakes an entirely idle session without periodic polling.
    template<class Refresh>
    uint32_t beforeWait(uint64_t now, bool allowed, bool supported, Refresh refresh)
    {
        if (!active()) return UINT32_MAX;
        const auto elapsed = now - started;
        if (elapsed >= 8000) {
            stop();
            return UINT32_MAX;
        }
        if (elapsed >= next) {
            next = elapsed < 5000 ? 5000 : 8000;
            if (visible && allowed) {
                if (decoded()) repaint = true;
                else if (supported && phase == Phase::waiting) refresh();
            }
        }
        return static_cast<uint32_t>(next - elapsed);
    }
};
