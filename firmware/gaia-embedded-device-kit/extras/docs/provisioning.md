# Provisioning

Use `gaia-device-runtime provision embedded-wifi` to redeem a GAIA enrollment code and generate a local `gaia_config.h` file. The generated file contains device credentials and Wi-Fi secrets and must not be committed.

Example:

```bash
gaia-device-runtime provision embedded-wifi \
  --target uno-r4-wifi \
  --project ./firmware/workbench-uno \
  --backend https://your-gaia-api.example.com \
  --code YOUR_PAIRING_CODE \
  --ssid "YOUR_WIFI_NAME" \
  --password "YOUR_WIFI_PASSWORD"
```

`--project` points to the sketch directory that should receive `gaia_config.h`. Use it for normal projects because app repos may contain multiple firmware sketches. Local bench testing can use `http://` only with `--allow-insecure-http`; production devices should use HTTPS.
