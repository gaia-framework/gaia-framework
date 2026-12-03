#include "../src/GaiaPollTiming.h"
#include <assert.h>
#include <stdint.h>

int main() {
  assert(Gaia::hasPollIntervalElapsed(0, 0, 0));
  assert(Gaia::hasPollIntervalElapsed(0xFFFFFFF0u, 0, 0));
  assert(!Gaia::hasPollIntervalElapsed(1099, 1000, 100));
  assert(Gaia::hasPollIntervalElapsed(1100, 1000, 100));

  const uint32_t beforeRollover = 0xFFFFFFF0u;

  assert(!Gaia::hasPollIntervalElapsed(0xFFFFFFFEu, beforeRollover, 32));
  assert(!Gaia::hasPollIntervalElapsed(0, beforeRollover, 32));
  assert(!Gaia::hasPollIntervalElapsed(15, beforeRollover, 32));
  assert(Gaia::hasPollIntervalElapsed(16, beforeRollover, 32));
  assert(Gaia::hasPollIntervalElapsed(1000, beforeRollover, 32));

  // A check delayed past the old absolute deadline must still run after wrap.
  assert(Gaia::hasPollIntervalElapsed(100, 0xFFFFF000u, 1000));
  assert(Gaia::hasPollIntervalElapsed(0x80001000u, 1000, 1000));
}
