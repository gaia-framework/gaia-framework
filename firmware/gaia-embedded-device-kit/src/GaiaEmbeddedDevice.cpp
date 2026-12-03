#include "GaiaEmbeddedDevice.h"
#include "GaiaEmbeddedProtocol.h"
#include "GaiaJsonLimits.h"
#include "GaiaPollTiming.h"

namespace Gaia {

  GaiaEmbeddedDevice::GaiaEmbeddedDevice(
    const GaiaEmbeddedDeviceOptions& options,
    GaiaHttpTransport& transport,
    const GaiaCommandRegistration* registrations,
    size_t registrationCount
  ) : options(options),
      transport(transport),
      dispatcher(registrations, registrationCount),
      backoff(options.initialBackoffMs ? options.initialBackoffMs : 1000, options.maxBackoffMs ? options.maxBackoffMs : 30000),
      lastPollAt(0),
      nextPollDelayMs(0),
      pollIntervalMs(options.defaultPollIntervalMs ? options.defaultPollIntervalMs : 1000) {
  }

  bool GaiaEmbeddedDevice::beginSession() {
    StaticJsonDocument<GAIA_EMBEDDED_SESSION_JSON_CAPACITY> doc;
    doc["firmwareVersion"] = safeText(options.firmwareVersion, "0.1.0");
    doc["bootId"] = String(millis());

    JsonObject device = doc.createNestedObject("device");
    device["deviceName"] = safeText(options.deviceName, "Embedded device");
    device["deviceKind"] = safeText(options.deviceKind, "embedded_device");
    device["platform"] = safeText(options.platform, "embedded");

    JsonObject clientInfo = device.createNestedObject("client");
    clientInfo["kind"] = safeText(options.clientKind, "embedded-http");
    clientInfo["version"] = safeText(options.firmwareVersion, "0.1.0");

    JsonArray supportedActions = doc.createNestedArray("supportedActions");
    JsonArray actionDescriptors = doc.createNestedArray("actionDescriptors");

    if (options.describe) {
      options.describe(supportedActions, actionDescriptors);
    }

    String body;
    serializeJson(doc, body);

    String response;
    if (!transport.postJson("/connected-devices/embedded/sessions", body, response)) {
      Serial.println("GAIA embedded session request failed.");
      scheduleNextPoll(false);
      return false;
    }

    StaticJsonDocument<GAIA_EMBEDDED_RESPONSE_JSON_CAPACITY> result;
    DeserializationError error = deserializeJson(result, response);

    if (error || !result["sessionId"].is<const char*>()) {
      Serial.print("GAIA embedded session response invalid: ");
      Serial.println(sanitizeDiagnostic(response, GAIA_EMBEDDED_MAX_DIAGNOSTIC_LENGTH));
      scheduleNextPoll(false);
      return false;
    }

    sessionId = result["sessionId"].as<String>();
    pollIntervalMs = result["pollIntervalMs"] | pollIntervalMs;
    backoff.reset();
    scheduleNextPoll(true);
    Serial.print("GAIA embedded session: ");
    Serial.println(sessionId);
    return true;
  }

  void GaiaEmbeddedDevice::loopOnce() {
    if (!hasPollIntervalElapsed(millis(), lastPollAt, nextPollDelayMs)) {
      return;
    }

    bool success = sessionId.length() == 0 ? beginSession() : checkIn();

    if (!success && sessionId.length() > 0) {
      resetSession();
    }
  }

  bool GaiaEmbeddedDevice::emitEvent(const char* event, JsonObject payload) {
    return eventQueue.push(event, payload);
  }

  const String& GaiaEmbeddedDevice::currentSessionId() const {
    return sessionId;
  }

  unsigned long GaiaEmbeddedDevice::currentPollIntervalMs() const {
    return pollIntervalMs;
  }

  bool GaiaEmbeddedDevice::checkIn() {
    StaticJsonDocument<GAIA_EMBEDDED_CHECKIN_JSON_CAPACITY> request;
    request["sessionId"] = sessionId;
    request.createNestedArray("results");
    JsonArray events = request.createNestedArray("events");
    eventQueue.appendTo(events);

    String body;
    serializeJson(request, body);

    String response;
    if (!transport.postJson("/connected-devices/embedded/check-ins", body, response)) {
      Serial.println("GAIA embedded check-in request failed.");
      scheduleNextPoll(false);
      return false;
    }

    StaticJsonDocument<GAIA_EMBEDDED_RESPONSE_JSON_CAPACITY> checkInResponse;
    DeserializationError error = deserializeJson(checkInResponse, response);

    if (error) {
      Serial.print("GAIA embedded check-in response invalid: ");
      Serial.println(sanitizeDiagnostic(response, GAIA_EMBEDDED_MAX_DIAGNOSTIC_LENGTH));
      scheduleNextPoll(false);
      return false;
    }

    eventQueue.clear();
    pollIntervalMs = checkInResponse["pollIntervalMs"] | pollIntervalMs;
    JsonArray commands = checkInResponse["commands"].as<JsonArray>();
    bool resultPosted = commands.size() == 0 ? true : postCommandResults(commands);
    scheduleNextPoll(resultPosted);
    return resultPosted;
  }

  bool GaiaEmbeddedDevice::postCommandResults(JsonArray commands) {
    StaticJsonDocument<GAIA_EMBEDDED_CHECKIN_JSON_CAPACITY> resultRequest;
    resultRequest["sessionId"] = sessionId;
    JsonArray results = resultRequest.createNestedArray("results");
    resultRequest.createNestedArray("events");

    for (JsonObject command : commands) {
      dispatcher.dispatch(command, results);
    }

    if (results.size() == 0) {
      return true;
    }

    String body;
    serializeJson(resultRequest, body);

    String response;
    if (!transport.postJson("/connected-devices/embedded/check-ins", body, response)) {
      Serial.println("GAIA embedded command result request failed.");
      return false;
    }

    return true;
  }

  void GaiaEmbeddedDevice::scheduleNextPoll(bool success) {
    lastPollAt = millis();

    if (success) {
      backoff.reset();
      nextPollDelayMs = pollIntervalMs;
      return;
    }

    nextPollDelayMs = backoff.nextDelay();
  }

  void GaiaEmbeddedDevice::resetSession() {
    sessionId = "";
  }

  const char* GaiaEmbeddedDevice::safeText(const char* value, const char* fallback) const {
    return value && value[0] ? value : fallback;
  }

} // namespace Gaia
