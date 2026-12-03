#pragma once

#include <stdint.h>

namespace Gaia {

  inline bool hasPollIntervalElapsed(uint32_t now, uint32_t scheduledAt, uint32_t delayMs) {
    // Unsigned elapsed time preserves the interval when the 32-bit clock wraps.
    return static_cast<uint32_t>(now - scheduledAt) >= delayMs;
  }

} // namespace Gaia
