#pragma once

// Copy this file to gaia_config.h or generate it with:
// gaia-device-runtime provision embedded-wifi --target uno-r4-wifi --project <project> --backend <api-url> --code <code> --ssid <ssid> --password <password>
// For local LAN bench testing only, the generator supports http:// URLs with --allow-insecure-http.

#define GAIA_API_URL "https://your-backend.example.com/api/v1"
#define GAIA_DEVICE_KEY "gdk_example_replace_me"
#define GAIA_WIFI_SSID "your-wifi"
#define GAIA_WIFI_PASSWORD "your-password"

#define GAIA_FIRMWARE_VERSION "0.1.0"
#define GAIA_ALLOW_INSECURE_HTTP 0
