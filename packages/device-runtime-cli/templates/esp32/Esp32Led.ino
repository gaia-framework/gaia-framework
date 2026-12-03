#include <ArduinoJson.h>
#include <HTTPClient.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include "src/gaia/GaiaEmbeddedDevice.h"
#include "src/gaia/GaiaEmbeddedProtocol.h"
#include "src/gaia/GaiaHttpTransport.h"
#include "src/gaia/GaiaJsonLimits.h"
#include "gaia_config.h"

#ifndef GAIA_ALLOW_INSECURE_HTTP
#define GAIA_ALLOW_INSECURE_HTTP 0
#endif

#ifndef GAIA_LED_PIN
#define GAIA_LED_PIN 2
#endif

class Esp32GaiaTransport : public Gaia::GaiaHttpTransport {
public:
  bool postJson(const char* route, const String& body, String& response) override {
    response = "";
    lastStatus = 0;
    String base(GAIA_API_URL);
    String url = base + route;
    if (url.startsWith("http://") && !GAIA_ALLOW_INSECURE_HTTP) {
      Serial.println("Refusing insecure HTTP request. Regenerate gaia_config.h with --allow-insecure-http for local bench testing only.");
      return false;
    }

    WiFiClientSecure secureClient;
    WiFiClient plainClient;
    secureClient.setInsecure();
    HTTPClient http;
    bool ok = url.startsWith("https://")
      ? http.begin(secureClient, url)
      : http.begin(plainClient, url);
    if (!ok) {
      Serial.println("GAIA HTTP begin failed.");
      return false;
    }

    http.addHeader("Content-Type", "application/json");
    http.addHeader("Accept", "application/json");
    http.addHeader("User-Agent", "GAIA-ESP32-Embedded/1.0");
    http.addHeader("Authorization", String("Device ") + GAIA_DEVICE_KEY);
    lastStatus = http.POST(body);
    response = http.getString();
    Serial.print("GAIA response ");
    Serial.println(lastStatus);
    if (lastStatus < 200 || lastStatus >= 300) {
      Serial.println(Gaia::sanitizeDiagnostic(response, GAIA_EMBEDDED_MAX_DIAGNOSTIC_LENGTH));
    }
    http.end();
    return lastStatus >= 200 && lastStatus < 300 && response.length() > 0;
  }

  int lastStatusCode() const override {
    return lastStatus;
  }

private:
  int lastStatus = 0;
};

void describeGaiaDevice(JsonArray supportedActions, JsonArray actionDescriptors) {
  supportedActions.add("arduino_ping");
  supportedActions.add("led_set_state");

  Gaia::addActionDescriptor(actionDescriptors, "arduino_ping", "arduino", "Arduino", "Ping", "sensor");
  JsonObject led = Gaia::addActionDescriptor(actionDescriptors, "led_set_state", "led", "LED", "Set built-in LED", "actuator");
  JsonArray params = led.createNestedArray("parameters");
  Gaia::addBooleanParameter(params, "on", "On", true);
}

void handlePing(JsonObject command, JsonArray results) {
  StaticJsonDocument<128> resultPayloadDoc;
  JsonObject resultPayload = resultPayloadDoc.to<JsonObject>();
  resultPayload["ok"] = true;
  resultPayload["source"] = "esp32";
  Gaia::addSuccessResult(results, command["id"] | "", resultPayload);
}

void handleLedSetState(JsonObject command, JsonArray results) {
  const char* id = command["id"] | "";
  JsonObject payload = command["payload"].as<JsonObject>();
  if (!payload["on"].is<bool>()) {
    Gaia::addInvalidPayloadResult(results, id, "Payload field 'on' is required.");
    return;
  }

  bool on = payload["on"].as<bool>();
  digitalWrite(GAIA_LED_PIN, on ? HIGH : LOW);
  StaticJsonDocument<128> resultPayloadDoc;
  JsonObject resultPayload = resultPayloadDoc.to<JsonObject>();
  resultPayload["on"] = on;
  resultPayload["source"] = "builtin-led";
  Gaia::addSuccessResult(results, id, resultPayload);
}

const Gaia::GaiaCommandRegistration registrations[] = {
  { "arduino_ping", handlePing },
  { "led_set_state", handleLedSetState },
};

Esp32GaiaTransport gaiaTransport;
Gaia::GaiaEmbeddedDeviceOptions gaiaOptions = {
  GAIA_FIRMWARE_VERSION,
  "ESP32",
  "esp32",
  "esp32",
  "embedded-http",
  describeGaiaDevice,
  1000,
  1000,
  30000,
};
Gaia::GaiaEmbeddedDevice gaia(gaiaOptions, gaiaTransport, registrations, sizeof(registrations) / sizeof(registrations[0]));

void connectWifi() {
  WiFi.mode(WIFI_STA);
  while (WiFi.status() != WL_CONNECTED) {
    Serial.print("Connecting to Wi-Fi ");
    Serial.println(GAIA_WIFI_SSID);
    WiFi.begin(GAIA_WIFI_SSID, GAIA_WIFI_PASSWORD);
    delay(3000);
  }
  Serial.print("Wi-Fi connected: ");
  Serial.println(WiFi.localIP());
}

void setup() {
  Serial.begin(115200);
  pinMode(GAIA_LED_PIN, OUTPUT);
  digitalWrite(GAIA_LED_PIN, LOW);
  connectWifi();
  gaia.beginSession();
}

void loop() {
  if (WiFi.status() != WL_CONNECTED) {
    connectWifi();
  }
  gaia.loopOnce();
}
