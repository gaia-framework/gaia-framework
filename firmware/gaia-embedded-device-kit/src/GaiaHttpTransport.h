#pragma once

#include <Arduino.h>

namespace Gaia {

  class GaiaHttpTransport {
  public:
    virtual ~GaiaHttpTransport() {
    }

    virtual bool postJson(const char* route, const String& body, String& response) = 0;

    virtual int lastStatusCode() const {
      return 0;
    }
  };

}
