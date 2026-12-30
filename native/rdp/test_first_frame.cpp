#include "dssh_first_frame.hpp"
#include <cstdio>

#define CHECK(x) do { if (!(x)) { std::fprintf(stderr, "First frame check failed at %d\n", __LINE__); return 1; } } while (false)

int main()
{
    DsshFirstFrame frame;
    int requests = 0;
    auto wait = [&](uint64_t now, bool allowed = true, bool supported = true) {
        return frame.beforeWait(now, allowed, supported, [&] { ++requests; });
    };
    frame.start(100);
    frame.takeRepaint(true);
    CHECK(wait(100) == 2000);
    CHECK(wait(2100) == 3000 && requests == 1);
    for (int t = 2101; t < 5100; ++t) wait(t);
    CHECK(requests == 1);
    CHECK(wait(5100) == 3000 && requests == 2);
    CHECK(wait(8100) == UINT32_MAX && !frame.active() && requests == 2);

    frame.start(0);
    frame.takeRepaint(false);
    wait(2000);
    frame.takeRepaint(true);
    wait(5000, false);
    CHECK(requests == 2);
    frame.start(0);
    frame.takeRepaint(true);
    wait(2000, true, false);
    frame.stop();
    frame.received();
    CHECK(wait(5000) == UINT32_MAX && requests == 2);

    frame.start(0);
    frame.takeRepaint(true);
    frame.presented(false, true);
    frame.received();
    frame.presented(true, false);
    wait(2000);
    CHECK(!frame.takeRepaint(false) && !frame.takeRepaint(true));
    wait(5000);
    CHECK(frame.takeRepaint(true) && !frame.takeRepaint(true));
    frame.presented(true, true);
    CHECK(wait(5100) == UINT32_MAX && requests == 2);

    frame.start(0);
    frame.takeRepaint(true);
    wait(6000);
    wait(6001);
    CHECK(requests == 3);
    std::puts("RDP initial frame recovery checks passed");
}
