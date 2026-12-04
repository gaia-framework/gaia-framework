---
title: Devices, bots and live media on a self-hosted GAIA
sidebar_label: Self-hosted integrations
---

# Devices, bots and live media

Start with a working [single-host installation](./self-hosted.md). Add only the capabilities you use. If your service already runs elsewhere, give GAIA its reachable endpoint and credentials. Shared examples contain no host-specific settings.

## Remote MCP tools

To try a shared server in the backend, [mount the Microsoft Learn example with Docker Compose](../core-concepts/mcp.md#docker-quickstart). For a separate service that handles remote tool connections, the [MCP gateway guide](./mcp-gateway.md#self-hosted-compose) covers the optional Compose file, image selection, service identities and verification. Personal server registration has its own opt-in.

## Devices over WebSocket

Enroll a supported [device runtime](../using-gaia/device-runtimes.mdx) using the reachable GAIA API. The default transport uses the authenticated `/local-agent` WebSocket. Test a harmless device command, disconnect and reconnect the runtime, then repeat the command. A remote device can use the same public HTTPS and WebSocket origin as native clients.

## Selecting local services

With Docker Compose 2.20.3 or later, add an `include` list to the installation's private `compose.override.yaml`. Keep only the entries you want. The following paths are relative to the checked-in base Compose file. Existing top-level `services` settings can stay in the same override.

```yaml
include:
  - ./addons/bots.yaml
  - ./addons/mqtt.yaml
```

After configuring the selected services, run `dc config --quiet`, then `dc up -d --wait` and `dc ps` using the helper from the main guide. Include selection persists across starts and upgrades. If retiring an add-on, stop and remove that service's container by name before removing its include. Keep its data volume for recovery.

The selected files define independent services on the base network. Configure these services through the documented private settings. Docker's [Compose include](https://docs.docker.com/reference/compose-file/include/) rejects conflicting definitions of an included service.

## Standard GAIA bots

1. Pull a versioned image you have access to or build the Dockerfile from a pinned [gaia-bots checkout](https://github.com/gaia-framework/gaia-bots). For a local build use a unique tag, for example `docker build -t gaia-bots:local-$(git rev-parse --short HEAD) .` from the bot checkout.
2. Set `GAIA_BOTS_IMAGE` in the installation's private `.env` to that tag or an immutable image reference. Create a private `bots.env` alongside it. In GAIA Admin create a **Bot Service** API key and put it in `GAIA_FRAMEWORK_API_KEY` in that file. Use the bot repo's `.env.example` for the token and enable flag for each platform, and set `GAIA_BOTS_DEFAULT_MODEL` to a model you have enabled.
3. Enable the bots include. It uses the private backend address and the configured web origin for user links. Start with a test platform token, link a GAIA account, send one DM and verify one reply. Restart the bot and repeat. Arrange a single active receiver when switching a production token to this installation.

## MQTT 5 on a LAN

The MQTT include starts a TLS-only Mosquitto listener with Dynamic Security and a persistent volume. Use a stable LAN IPv4 address on the host and a DNS name your devices resolve to it. For an existing compatible broker skip the local include and configure the same backend settings with that broker's addresses. See [supported broker and provisioning types](../using-gaia/mqtt-connected-devices.mdx#configuration).

1. Set `GAIA_MQTT_LAN_IP` in the installation's private `.env` to that LAN interface's address. Restrict TCP 8883 to intended LAN or VPN clients in the host firewall. Ensure your router does not forward it from the internet.
2. Under the installation directory, create `mqtt/tls/` with the CA certificate `ca.crt`, broker certificate chain `server.crt` and matching private key `server.key`. Include both `mosquitto` and the device-facing DNS name in the certificate's subject alternative names. The broker process must be able to read the key. Keep the private directory and key restricted. Store the issuing CA's private key separately and install only its public CA certificate on clients.
3. Put a generated admin password alone in `mqtt/admin-password`. In the installation's `backend.env` set the following values, including the same admin password and a separate generated gateway password. The admin password file bootstraps a fresh broker volume. Changing that file alone does not rotate an existing credential.

```dotenv
CONNECTED_DEVICE_MQTT_ENABLED=true
CONNECTED_DEVICE_MQTT_INTERNAL_BROKER_URL=mqtts://mosquitto:8883
CONNECTED_DEVICE_MQTT_PUBLIC_BROKER_URL=mqtts://broker.example.test:8883
CONNECTED_DEVICE_MQTT_TLS_CA_PATH=/etc/gaia/mqtt-ca.crt
CONNECTED_DEVICE_MQTT_GATEWAY_USERNAME=gaia-gateway
CONNECTED_DEVICE_MQTT_GATEWAY_PASSWORD=<gateway-secret>
CONNECTED_DEVICE_MQTT_ADMIN_USERNAME=gaia-dynsec-admin
CONNECTED_DEVICE_MQTT_ADMIN_PASSWORD=<admin-secret>
```

Mount just the CA certificate into the backend. Add this under `services` in the private override beside the MQTT include:

```yaml
services:
  backend:
    volumes:
      - ${GAIA_HOST_DIR}/mqtt/tls/ca.crt:/etc/gaia/mqtt-ca.crt:ro
```

Enroll a new MQTT device instance with its own credentials. Verify a harmless command and its result before and after `dc restart mosquitto`. Check that anonymous connections fail. Include the broker volume and private TLS files in your [backup](./self-hosted-backup.md). Remote devices can use the WebSocket path, a VPN to the broker, or a reachable supported broker. Ordinary Cloudflare HTTPS tunnel routes require client software for raw TCP. [Cloudflare protocol support](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/routing-to-tunnel/protocols/)

## Live camera and recording

Device commands can use either transport above. GAIA's device camera publishes H.264 using WHIP Ingress. Viewers subscribe over WebRTC. A runtime must advertise the corresponding source and tracks. Test audio only for a source that actually publishes audio.

| Where media runs | Operator setup |
| --- | --- |
| LiveKit Cloud | Select `REALTIME_MEDIA_DEPLOYMENT=cloud`. Use your project's HTTPS API and WSS endpoint, matching API key and secret, and configure the signed webhook to reach GAIA. Check Ingress, participant usage, Egress, bandwidth and concurrency against your account's allowance. |
| Your own media host | Select `REALTIME_MEDIA_DEPLOYMENT=self_hosted`. Use the [upstream Linux VM deployment](https://docs.livekit.io/transport/self-hosting/vm/) with trusted certificates, Ingress for WHIP and Egress for recordings. For a home network, use reachable private routes for every publisher and viewer, or configure public signaling, WHIP, ICE and TURN with the actual advertised addresses and firewall rules. Behind carrier-grade NAT, use reachable media infrastructure or private connectivity. |

Follow [GAIA's media configuration and staging guide](../using-gaia/realtime-media.mdx#production) for both modes. Keep TLS validation enabled, configure the signed webhook at `/api/v1/realtime-media/livekit/webhook`, and use private S3-compatible or Azure Blob staging accessible to both GAIA and Egress. The backend's local filesystem for durable Media is independent of staging. Cloud Egress needs a reachable object-store endpoint. Keep Redis and staging administration private.

For self-hosting, configure the server's WHIP base URL, Ingress's public HTTPS endpoint and GAIA's documented `whip_proxy_enabled` setting. Publish only the ports your chosen topology requires. Use a trusted TLS proxy for signaling and WHIP, and direct or relayed ICE connectivity for media. Two working HTTPS hostnames alone cannot validate WebRTC. An upstream Linux deployment or an existing media service can serve GAIA on a Mac. Docker Desktop, home NAT and host firewall behavior require an actual off-LAN test. [LiveKit deployment](https://docs.livekit.io/transport/self-hosting/deployment/) · [Firewall ports](https://docs.livekit.io/transport/self-hosting/ports-firewall/) · [Ingress](https://docs.livekit.io/transport/self-hosting/ingress/) · [Cloud quotas](https://docs.livekit.io/deploy/admin/quotas-and-limits/)

From **Connected Devices → Live**, publish from the physical device, watch on cellular or another external network, reconnect the viewer, then stop. Verify other users cannot view the session. If recording is enabled, play the resulting private Media file and verify temporary staging cleanup. A connected signaling socket or a healthy container alone does not exercise these paths.
