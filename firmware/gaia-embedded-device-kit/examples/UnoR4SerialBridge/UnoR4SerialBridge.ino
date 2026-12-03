#include <ArduinoJson.h>

static const unsigned long BAUD_RATE = 115200;
static const size_t LINE_BUFFER_SIZE = 512;

char lineBuffer[LINE_BUFFER_SIZE];
size_t lineLength = 0;
bool discardingLine = false;

void setup() {
  Serial.begin(BAUD_RATE);
  pinMode(LED_BUILTIN, OUTPUT);
  digitalWrite(LED_BUILTIN, LOW);
}

void loop() {
  while (Serial.available() > 0) {
    char c = static_cast<char>(Serial.read());
    if (discardingLine) {
      if (c == '\n') {
        discardingLine = false;
      }
      continue;
    }

    if (c == '\r') continue;
    if (c == '\n') {
      lineBuffer[lineLength] = '\0';
      if (lineLength > 0) handleLine(lineBuffer);
      lineLength = 0;
      continue;
    }
    if (lineLength < LINE_BUFFER_SIZE - 1) {
      lineBuffer[lineLength++] = c;
    } else {
      lineLength = 0;
      discardingLine = true;
      sendError("unknown", "line_too_long");
    }
  }
}

void handleLine(const char* line) {
  StaticJsonDocument<768> doc;
  DeserializationError error = deserializeJson(doc, line);
  if (error) {
    sendError("unknown", "invalid_json");
    return;
  }

  const char* type = doc["type"] | "";
  if (strcmp(type, "hello") == 0) {
    sendHello();
    return;
  }

  const char* id = doc["id"] | "";
  const char* action = doc["action"] | "";
  if (strlen(id) == 0 || strlen(action) == 0) {
    sendError("unknown", "missing_id_or_action");
    return;
  }

  if (strcmp(action, "arduino_ping") == 0) {
    StaticJsonDocument<192> payload;
    payload["ok"] = true;
    payload["device"] = "arduino_uno_r4_wifi";
    sendSuccess(id, payload.as<JsonObject>());
    return;
  }

  if (strcmp(action, "led_set_state") == 0) {
    JsonVariant onValue = doc["payload"]["on"];
    if (!onValue.is<bool>()) {
      sendError(id, "payload.on_required");
      return;
    }

    bool on = onValue.as<bool>();
    digitalWrite(LED_BUILTIN, on ? HIGH : LOW);
    StaticJsonDocument<192> payload;
    payload["on"] = on;
    payload["source"] = "builtin-led";
    sendSuccess(id, payload.as<JsonObject>());
    return;
  }

  sendError(id, "unknown_action");
}

void sendHello() {
  Serial.print(F("{\"type\":\"hello\",\"device\":\"arduino_uno_r4_wifi\",\"name\":\"Workbench Arduino Controller\",\"firmwareVersion\":\"phase1-serial-1.0.0\",\"actions\":["));
  Serial.print(F("{\"action\":\"arduino_ping\",\"capability\":\"arduino\",\"capabilityLabel\":\"Arduino\",\"label\":\"Ping\",\"kind\":\"sensor\"},"));
  Serial.print(F("{\"action\":\"led_set_state\",\"capability\":\"led\",\"capabilityLabel\":\"LED\",\"label\":\"Set built-in LED\",\"kind\":\"actuator\",\"parameters\":[{\"name\":\"on\",\"label\":\"On\",\"type\":\"boolean\",\"required\":true}]}"));
  Serial.println(F("],\"events\":[]}"));
}

void sendSuccess(const char* id, JsonObject payload) {
  StaticJsonDocument<384> response;
  response["id"] = id;
  response["success"] = true;
  response["payload"] = payload;
  serializeJson(response, Serial);
  Serial.println();
}

void sendError(const char* id, const char* message) {
  StaticJsonDocument<192> response;
  response["id"] = id;
  response["success"] = false;
  response["error"] = message;
  serializeJson(response, Serial);
  Serial.println();
}
