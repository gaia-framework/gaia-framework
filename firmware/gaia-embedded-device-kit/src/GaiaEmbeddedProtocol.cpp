#include "GaiaEmbeddedProtocol.h"
#include "GaiaJsonLimits.h"

namespace Gaia {

  void sanitizeError(const char* input, char* output, size_t outputSize) {
    if (outputSize == 0) {
      return;
    }

    size_t index = 0;

    while (input && input[index] && index < outputSize - 1 && index < GAIA_EMBEDDED_MAX_ERROR_LENGTH) {
      char value = input[index];
      output[index] = (value >= 32 && value <= 126) ? value : '?';
      index++;
    }

    output[index] = '\0';
  }

  String sanitizeDiagnostic(const String& input, size_t maxLength) {
    String output;
    size_t limit = min(input.length(), maxLength);
    output.reserve(limit);

    for (size_t index = 0; index < limit; index++) {
      char value = input[index];
      output += (value >= 32 && value <= 126) ? value : '?';
    }

    return output;
  }

  void addSuccessResult(JsonArray results, const char* commandId, JsonObject payload) {
    JsonObject result = results.createNestedObject();
    result["commandId"] = commandId;
    result["success"] = true;
    result["payload"].set(payload);
  }

  void addErrorResult(JsonArray results, const char* commandId, const char* errorText) {
    char sanitized[GAIA_EMBEDDED_MAX_ERROR_LENGTH + 1];
    sanitizeError(errorText, sanitized, sizeof(sanitized));

    JsonObject result = results.createNestedObject();
    result["commandId"] = commandId;
    result["success"] = false;
    result["error"] = sanitized;
  }

  void addInvalidPayloadResult(JsonArray results, const char* commandId, const char* errorText) {
    addErrorResult(results, commandId, errorText && errorText[0] ? errorText : "Invalid payload.");
  }

  void addUnsupportedActionResult(JsonArray results, const char* commandId) {
    addErrorResult(results, commandId, "Unsupported action.");
  }

  JsonObject addActionDescriptor(
    JsonArray descriptors,
    const char* action,
    const char* capability,
    const char* capabilityLabel,
    const char* label,
    const char* kind
  ) {
    JsonObject descriptor = descriptors.createNestedObject();
    descriptor["action"] = action;
    descriptor["capability"] = capability;
    descriptor["capabilityLabel"] = capabilityLabel;
    descriptor["label"] = label;
    descriptor["kind"] = kind;
    return descriptor;
  }

  JsonObject addBooleanParameter(JsonArray parameters, const char* name, const char* label, bool required) {
    JsonObject parameter = parameters.createNestedObject();
    parameter["name"] = name;
    parameter["label"] = label;
    parameter["type"] = "boolean";
    parameter["required"] = required;
    return parameter;
  }

  JsonObject addIntegerParameter(
    JsonArray parameters,
    const char* name,
    const char* label,
    bool required,
    int minimum,
    int maximum,
    int step
  ) {
    JsonObject parameter = parameters.createNestedObject();
    parameter["name"] = name;
    parameter["label"] = label;
    parameter["type"] = "integer";
    parameter["required"] = required;
    parameter["min"] = minimum;
    parameter["max"] = maximum;
    parameter["step"] = step;
    return parameter;
  }

  JsonObject addNumberParameter(
    JsonArray parameters,
    const char* name,
    const char* label,
    bool required,
    float minimum,
    float maximum,
    float step
  ) {
    JsonObject parameter = parameters.createNestedObject();
    parameter["name"] = name;
    parameter["label"] = label;
    parameter["type"] = "number";
    parameter["required"] = required;
    parameter["min"] = minimum;
    parameter["max"] = maximum;
    parameter["step"] = step;
    return parameter;
  }

  JsonObject addStringParameter(JsonArray parameters, const char* name, const char* label, bool required) {
    JsonObject parameter = parameters.createNestedObject();
    parameter["name"] = name;
    parameter["label"] = label;
    parameter["type"] = "string";
    parameter["required"] = required;
    return parameter;
  }

  JsonObject addEnumParameter(
    JsonArray parameters,
    const char* name,
    const char* label,
    bool required,
    const char* const* values,
    size_t valueCount
  ) {
    JsonObject parameter = parameters.createNestedObject();
    parameter["name"] = name;
    parameter["label"] = label;
    parameter["type"] = "enum";
    parameter["required"] = required;

    JsonArray options = parameter.createNestedArray("options");

    for (size_t index = 0; index < valueCount; index++) {
      JsonObject option = options.createNestedObject();
      option["value"] = values[index];
      option["label"] = values[index];
    }

    return parameter;
  }

}
