#pragma once

#include <Arduino.h>
#include <ArduinoJson.h>

namespace Gaia {

  void sanitizeError(const char* input, char* output, size_t outputSize);
  String sanitizeDiagnostic(const String& input, size_t maxLength);

  void addSuccessResult(JsonArray results, const char* commandId, JsonObject payload);
  void addErrorResult(JsonArray results, const char* commandId, const char* errorText);
  void addInvalidPayloadResult(JsonArray results, const char* commandId, const char* errorText);
  void addUnsupportedActionResult(JsonArray results, const char* commandId);

  JsonObject addActionDescriptor(
    JsonArray descriptors,
    const char* action,
    const char* capability,
    const char* capabilityLabel,
    const char* label,
    const char* kind
  );

  JsonObject addBooleanParameter(JsonArray parameters, const char* name, const char* label, bool required);

  JsonObject addIntegerParameter(
    JsonArray parameters,
    const char* name,
    const char* label,
    bool required,
    int minimum,
    int maximum,
    int step
  );

  JsonObject addNumberParameter(
    JsonArray parameters,
    const char* name,
    const char* label,
    bool required,
    float minimum,
    float maximum,
    float step
  );

  JsonObject addStringParameter(JsonArray parameters, const char* name, const char* label, bool required);

  JsonObject addEnumParameter(
    JsonArray parameters,
    const char* name,
    const char* label,
    bool required,
    const char* const* values,
    size_t valueCount
  );

}
