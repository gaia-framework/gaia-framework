#pragma once

// Copy to gaia_config.h or generate with:
// gaia-device-runtime provision embedded-wifi --target esp32 --project <project> --backend <api-url> --code <code> --ssid <ssid> --password <password>

#define GAIA_API_URL "https://example.com/api/v1"
#define GAIA_DEVICE_KEY "gdk_example"
#define GAIA_WIFI_SSID "Your Wi-Fi"
#define GAIA_WIFI_PASSWORD "Your Wi-Fi password"

#define GAIA_FIRMWARE_VERSION "0.1.0"
#define GAIA_ALLOW_INSECURE_HTTP 0
#define GAIA_LED_PIN 2
