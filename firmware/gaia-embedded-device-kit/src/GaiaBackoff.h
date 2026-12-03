#pragma once

#include <Arduino.h>

namespace Gaia {

  class GaiaBackoff {
  public:
    GaiaBackoff(unsigned long initialMs, unsigned long maxMs);

    unsigned long nextDelay();
    void reset();

  private:
    unsigned long initialMs;
    unsigned long maxMs;
    unsigned long currentMs;
  };

}
