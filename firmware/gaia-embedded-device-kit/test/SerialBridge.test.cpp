#include "support/Arduino.h"
#include <ArduinoJson.h>
#include <assert.h>

TestSerial Serial;
int ledState = LOW;

// Arduino normally generates these declarations before compiling a sketch.
void handleLine(const char* line);
void sendHello();
void sendSuccess(const char* id, JsonObject payload);
void sendError(const char* id, const char* message);

#ifdef GAIA_CLI_TEMPLATE
#include "../../../packages/device-runtime-cli/templates/uno-r4-serial/UnoR4SerialBridge.ino"
#else
#include "../examples/UnoR4SerialBridge/UnoR4SerialBridge.ino"
#endif

void feed(const std::string& bytes) {
  Serial.input += bytes;
  loop();
}

void reset() {
  Serial = TestSerial();
  lineLength = 0;
  ledState = LOW;
}

int main() {
  const std::string command = "{\"id\":\"valid\",\"action\":\"led_set_state\",\"payload\":{\"on\":true}}";

  setup();
  feed(command + "\r\n");

  assert(ledState == HIGH);
  assert(Serial.output.find("\"success\":true") != std::string::npos);

  reset();
  feed(std::string(512, 'x') + command + "\n");

  assert(ledState == LOW);
  assert(Serial.output.find("line_too_long") != std::string::npos);
  assert(Serial.output.find("valid") == std::string::npos);

  // Overflow and its trailing command may arrive in different serial reads.
  reset();
  feed(std::string(2048, 'x'));

  const std::string overflowError = Serial.output;

  feed(command + "\r");

  assert(ledState == LOW);
  assert(Serial.output == overflowError);

  feed("\n" + command + "\n");

  assert(ledState == HIGH);
  assert(Serial.output.find("\"id\":\"valid\"") != std::string::npos);

  // The longest accepted line and the next ordinary command still work.
  reset();
  feed(command + std::string(511 - command.size(), ' ') + "\n");

  assert(ledState == HIGH);

  reset();
  feed(std::string(512, 'x') + "\n" + std::string(512, 'y') + "\n");

  const size_t first = Serial.output.find("line_too_long");

  assert(first != std::string::npos);
  assert(Serial.output.find("line_too_long", first + 1) != std::string::npos);

  assert(ledState == LOW);
}
