#pragma once

#include <ArduinoJson.h>

namespace Gaia {

  typedef void (*GaiaCommandHandler)(JsonObject command, JsonArray results);

  struct GaiaCommandRegistration {
    const char* action;
    GaiaCommandHandler handler;
  };

  class GaiaCommandDispatcher {
  public:
    GaiaCommandDispatcher(const GaiaCommandRegistration* registrations, size_t count);

    bool dispatch(JsonObject command, JsonArray results) const;

  private:
    const GaiaCommandRegistration* registrations;
    size_t count;
  };

}
