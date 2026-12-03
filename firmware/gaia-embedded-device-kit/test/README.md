# Firmware regressions

The Firmware workflow runs these host C++ tests before compiling board examples.
They need a C++11 compiler and ArduinoJson 6.21.5, with no board or credentials.

`SerialBridge.test.cpp` includes the actual serial sketch and uses an in-memory
serial port and LED adapter. It checks oversized lines, fragmented input,
recovery at the next newline, accepted boundary lengths and ordinary commands.
Run it twice to cover the library example and CLI template.

`PollTiming.test.cpp` checks the polling clock arithmetic across 32-bit rollover,
initial scheduling and delayed checks. Board compilation also checks the device
scheduler's integration with this helper. These tests do not replace physical
serial/network qualification.

```bash
tests=firmware/gaia-embedded-device-kit/test
json_include="$HOME/Arduino/libraries/ArduinoJson/src"

g++ -std=c++11 -Wall -Wextra -Werror "$tests/PollTiming.test.cpp" -o /tmp/gaia-poll-test
/tmp/gaia-poll-test

g++ -std=c++11 -Wall -Wextra -Werror -I"$json_include" "$tests/SerialBridge.test.cpp" -o /tmp/gaia-serial-test
/tmp/gaia-serial-test

g++ -std=c++11 -Wall -Wextra -Werror -I"$json_include" -DGAIA_CLI_TEMPLATE "$tests/SerialBridge.test.cpp" -o /tmp/gaia-serial-template-test
/tmp/gaia-serial-template-test
```
