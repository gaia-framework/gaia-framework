#include "GaiaBackoff.h"

namespace Gaia {

  GaiaBackoff::GaiaBackoff(unsigned long initialMs, unsigned long maxMs)
    : initialMs(initialMs), maxMs(maxMs), currentMs(0) {
  }

  unsigned long GaiaBackoff::nextDelay() {
    if (currentMs == 0) {
      currentMs = initialMs;
    } else {
      currentMs = min(maxMs, currentMs * 2);
    }

    return currentMs;
  }

  void GaiaBackoff::reset() {
    currentMs = 0;
  }

}
