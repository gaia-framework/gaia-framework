#include "GaiaEventQueue.h"

namespace Gaia {

  GaiaEventQueue::GaiaEventQueue() : count(0) {
  }

  bool GaiaEventQueue::push(const char* event, JsonObject payload) {
    if (count >= MAX_EVENTS) {
      return false;
    }

    names[count] = event;
    serializeJson(payload, payloads[count]);
    count++;
    return true;
  }

  void GaiaEventQueue::appendTo(JsonArray events) {
    for (size_t index = 0; index < count; index++) {
      JsonObject entry = events.createNestedObject();
      entry["event"] = names[index];

      StaticJsonDocument<256> payloadDoc;
      if (deserializeJson(payloadDoc, payloads[index]) == DeserializationError::Ok) {
        entry["payload"].set(payloadDoc.as<JsonObject>());
      }
    }
  }

  void GaiaEventQueue::clear() {
    for (size_t index = 0; index < count; index++) {
      names[index] = "";
      payloads[index] = "";
    }

    count = 0;
  }

  size_t GaiaEventQueue::size() const {
    return count;
  }

}
