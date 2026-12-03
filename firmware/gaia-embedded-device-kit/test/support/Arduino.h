#pragma once

#include <stddef.h>
#include <stdint.h>
#include <string>

#define F(value) value
#define LED_BUILTIN 13
#define OUTPUT 1
#define LOW 0
#define HIGH 1

class TestSerial {
public:
  std::string input;
  std::string output;
  size_t position = 0;

  void begin(unsigned long) {
  }

  int available() const {
    return input.size() - position;
  }

  int read() {
    return input[position++];
  }

  void print(const char* text) {
    output += text;
  }

  void println(const char* text = "") {
    output += std::string(text) + "\n";
  }

  size_t write(uint8_t value) {
    output += static_cast<char>(value);
    return 1;
  }

  size_t write(const uint8_t* values, size_t length) {
    output.append(reinterpret_cast<const char*>(values), length);
    return length;
  }
};

extern TestSerial Serial;
extern int ledState;

inline void pinMode(int, int) {
}

inline void digitalWrite(int, int state) {
  ledState = state;
}
