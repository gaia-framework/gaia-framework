#pragma once

#include <Arduino.h>
#include <ArduinoJson.h>

namespace Gaia {

  class GaiaEventQueue {
  public:
    GaiaEventQueue();

    bool push(const char* event, JsonObject payload);
    void appendTo(JsonArray events);
    void clear();
    size_t size() const;

  private:
    static const size_t MAX_EVENTS = 8;
    String names[MAX_EVENTS];
    String payloads[MAX_EVENTS];
    size_t count;
  };

}
