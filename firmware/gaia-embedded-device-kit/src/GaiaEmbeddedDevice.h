#pragma once

#include <Arduino.h>
#include <ArduinoJson.h>
#include "GaiaBackoff.h"
#include "GaiaCommandDispatcher.h"
#include "GaiaEventQueue.h"
#include "GaiaHttpTransport.h"

namespace Gaia {

  typedef void (*GaiaDescriptorBuilder)(JsonArray supportedActions, JsonArray actionDescriptors);

  struct GaiaEmbeddedDeviceOptions {
    const char* firmwareVersion;
    const char* deviceName;
    const char* deviceKind;
    const char* platform;
    const char* clientKind;
    GaiaDescriptorBuilder describe;
    unsigned long defaultPollIntervalMs;
    unsigned long initialBackoffMs;
    unsigned long maxBackoffMs;
  };

  class GaiaEmbeddedDevice {
  public:
    GaiaEmbeddedDevice(
      const GaiaEmbeddedDeviceOptions& options,
      GaiaHttpTransport& transport,
      const GaiaCommandRegistration* registrations,
      size_t registrationCount
    );

    bool beginSession();
    void loopOnce();
    bool emitEvent(const char* event, JsonObject payload);
    const String& currentSessionId() const;
    unsigned long currentPollIntervalMs() const;

  private:
    GaiaEmbeddedDeviceOptions options;
    GaiaHttpTransport& transport;
    GaiaCommandDispatcher dispatcher;
    GaiaEventQueue eventQueue;
    GaiaBackoff backoff;
    String sessionId;
    unsigned long lastPollAt;
    unsigned long nextPollDelayMs;
    unsigned long pollIntervalMs;

    bool checkIn();
    bool postCommandResults(JsonArray commands);
    void scheduleNextPoll(bool success);
    void resetSession();
    const char* safeText(const char* value, const char* fallback) const;
  };

} // namespace Gaia
