#include <ArduinoJson.h>
#include <GaiaBackoff.h>
#include <GaiaCommandDispatcher.h>
#include <GaiaEmbeddedDevice.h>
#include <GaiaEmbeddedProtocol.h>
#include <GaiaEventQueue.h>
#include <GaiaHttpTransport.h>

class CompileCheckTransport : public Gaia::GaiaHttpTransport {
public:
  bool postJson(const char* route, const String& body, String& response) override {
    (void)route;
    (void)body;
    response = "{\"sessionId\":\"compile-check\",\"pollIntervalMs\":1000,\"commands\":[]}";
    return true;
  }
};

void describeCompileCheck(JsonArray supportedActions, JsonArray actionDescriptors) {
  supportedActions.add("arduino_ping");
  Gaia::addActionDescriptor(actionDescriptors, "arduino_ping", "arduino", "Arduino", "Ping", "sensor");
}

void handlePing(JsonObject command, JsonArray results) {
  StaticJsonDocument<64> payloadDoc;
  JsonObject payload = payloadDoc.to<JsonObject>();
  payload["ok"] = true;
  Gaia::addSuccessResult(results, command["id"] | "compile-check", payload);
}

const Gaia::GaiaCommandRegistration registrations[] = {
  { "arduino_ping", handlePing },
};

void setup() {
  StaticJsonDocument<512> doc;
  JsonArray descriptors = doc.createNestedArray("descriptors");
  JsonObject descriptor = Gaia::addActionDescriptor(
    descriptors,
    "led_set_state",
    "led",
    "LED",
    "Set LED",
    "actuator"
  );
  JsonArray parameters = descriptor.createNestedArray("parameters");
  Gaia::addBooleanParameter(parameters, "on", "On", true);

  JsonObject command = doc.createNestedObject("command");
  command["id"] = "compile-check";
  command["action"] = "arduino_ping";
  JsonArray results = doc.createNestedArray("results");

  Gaia::GaiaCommandDispatcher dispatcher(registrations, 1);
  dispatcher.dispatch(command, results);

  Gaia::GaiaEventQueue events;
  StaticJsonDocument<64> payloadDoc;
  JsonObject payload = payloadDoc.to<JsonObject>();
  payload["ready"] = true;
  events.push("device.compile_check", payload);
  JsonArray eventOutput = doc.createNestedArray("events");
  events.appendTo(eventOutput);

  Gaia::GaiaBackoff backoff(1000, 8000);
  backoff.nextDelay();
  backoff.reset();

  Gaia::GaiaEmbeddedDeviceOptions options = {
    "compile-check",
    "Compile Check",
    "compile_check",
    "arduino",
    "embedded-http",
    describeCompileCheck,
    1000,
    1000,
    8000,
  };
  CompileCheckTransport transport;
  Gaia::GaiaEmbeddedDevice device(options, transport, registrations, 1);
  device.beginSession();
}

void loop() {}
