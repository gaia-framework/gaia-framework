#include <ArduinoJson.h>
#include <WiFiS3.h>
#include "src/gaia/GaiaEmbeddedDevice.h"
#include "src/gaia/GaiaEmbeddedProtocol.h"
#include "src/gaia/GaiaHttpTransport.h"
#include "src/gaia/GaiaJsonLimits.h"
#include "gaia_config.h"

#ifndef GAIA_ALLOW_INSECURE_HTTP
#define GAIA_ALLOW_INSECURE_HTTP 0
#endif

struct GaiaUrl {
  String host;
  String path;
  int port;
  bool secure;
};

class UnoR4GaiaTransport : public Gaia::GaiaHttpTransport {
public:
  bool postJson(const char* route, const String& body, String& response) override {
    lastStatus = 0;
    lastStatusLine = "";
    response = "";
    GaiaUrl base = parseGaiaUrl(GAIA_API_URL);
    String path = joinPath(base.path, route);

    if (!base.secure && !GAIA_ALLOW_INSECURE_HTTP) {
      Serial.println("Refusing insecure HTTP request. Regenerate gaia_config.h with --allow-insecure-http for local bench testing only.");
      return false;
    }

    Client& client = base.secure ? static_cast<Client&>(sslClient) : static_cast<Client&>(plainClient);
    Serial.print("GAIA POST ");
    Serial.print(base.secure ? "https://" : "http://");
    Serial.print(base.host);
    Serial.print(":");
    Serial.print(base.port);
    Serial.println(path);

    if (!client.connect(base.host.c_str(), base.port)) {
      Serial.print(base.secure ? "HTTPS" : "HTTP");
      Serial.print(" connect failed: host=");
      Serial.print(base.host);
      Serial.print(" port=");
      Serial.println(base.port);
      return false;
    }

    client.print("POST ");
    client.print(path);
    client.println(" HTTP/1.1");
    client.print("Host: ");
    client.println(base.host);
    client.println("Connection: close");
    client.println("User-Agent: GAIA-Arduino-Embedded/1.0");
    client.println("Accept: application/json");
    client.println("ngrok-skip-browser-warning: true");
    client.println("Content-Type: application/json");
    client.print("Authorization: Device ");
    client.println(GAIA_DEVICE_KEY);
    client.print("Content-Length: ");
    client.println(body.length());
    client.println();
    client.print(body);

    readHttpResponse(client, response);
    client.stop();
    Serial.print("GAIA response ");
    Serial.print(lastStatus);
    Serial.print(": ");
    Serial.println(lastStatusLine);
    if (lastStatus < 200 || lastStatus >= 300) {
      Serial.println(Gaia::sanitizeDiagnostic(response, GAIA_EMBEDDED_MAX_DIAGNOSTIC_LENGTH));
      return false;
    }
    return response.length() > 0;
  }

  int lastStatusCode() const override {
    return lastStatus;
  }

private:
  WiFiSSLClient sslClient;
  WiFiClient plainClient;
  int lastStatus = 0;
  String lastStatusLine;

  GaiaUrl parseGaiaUrl(const char* url) {
    String value(url);
    bool secure = true;
    if (value.startsWith("https://")) {
      value.replace("https://", "");
    } else if (value.startsWith("http://")) {
      secure = false;
      value.replace("http://", "");
    } else {
      Serial.println("GAIA_API_URL must start with https:// or http://.");
    }

    int slash = value.indexOf('/');
    String hostPort = slash >= 0 ? value.substring(0, slash) : value;
    String path = slash >= 0 ? value.substring(slash) : "";
    int colon = hostPort.indexOf(':');
    GaiaUrl parsed;
    parsed.host = colon >= 0 ? hostPort.substring(0, colon) : hostPort;
    parsed.port = colon >= 0 ? hostPort.substring(colon + 1).toInt() : (secure ? 443 : 80);
    parsed.path = path;
    parsed.secure = secure;
    return parsed;
  }

  int parseStatusCode(const String& statusLine) {
    int firstSpace = statusLine.indexOf(' ');
    if (firstSpace < 0 || firstSpace + 4 > statusLine.length()) {
      return 0;
    }
    return statusLine.substring(firstSpace + 1, firstSpace + 4).toInt();
  }

  String joinPath(const String& basePath, const String& route) {
    if (basePath.length() == 0) {
      return route;
    }
    if (basePath.endsWith("/") && route.startsWith("/")) {
      return basePath + route.substring(1);
    }
    if (!basePath.endsWith("/") && !route.startsWith("/")) {
      return basePath + "/" + route;
    }
    return basePath + route;
  }

  void readHttpResponse(Client& client, String& response) {
    bool inBody = false;
    bool sawStatusLine = false;
    unsigned long deadline = millis() + 10000;
    while (millis() < deadline && (client.connected() || client.available())) {
      while (client.available()) {
        String line = client.readStringUntil('\n');
        if (!inBody) {
          if (!sawStatusLine) {
            lastStatusLine = line;
            lastStatusLine.trim();
            lastStatus = parseStatusCode(lastStatusLine);
            sawStatusLine = true;
          }
          if (line == "\r" || line.length() == 0) {
            inBody = true;
          }
        } else {
          response += line;
          response += "\n";
        }
      }
    }
    response.trim();
  }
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
  resultPayload["source"] = "uno-r4-wifi";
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
  digitalWrite(LED_BUILTIN, on ? HIGH : LOW);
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

UnoR4GaiaTransport gaiaTransport;
Gaia::GaiaEmbeddedDeviceOptions gaiaOptions = {
  GAIA_FIRMWARE_VERSION,
  "Arduino UNO R4 WiFi",
  "arduino_uno_r4_wifi",
  "arduino",
  "embedded-http",
  describeGaiaDevice,
  1000,
  1000,
  30000,
};
Gaia::GaiaEmbeddedDevice gaia(gaiaOptions, gaiaTransport, registrations, sizeof(registrations) / sizeof(registrations[0]));

void connectWifi() {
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
  pinMode(LED_BUILTIN, OUTPUT);
  digitalWrite(LED_BUILTIN, LOW);
  Serial.begin(115200);
  delay(1000);
  connectWifi();
  gaia.beginSession();
}

void loop() {
  if (WiFi.status() != WL_CONNECTED) {
    connectWifi();
  }
  gaia.loopOnce();
}
