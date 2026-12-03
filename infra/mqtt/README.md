# MQTT reference broker

GAIA's generic MQTT 5 adapter uses Eclipse Mosquitto with the Dynamic Security
plugin. The broker denies anonymous access and provisions one client and exact
topic ACL set for each connected-device credential.

The development listener is MQTT on port `1883`. The TLS listener is MQTT over
TLS on port `8883`. Generate development certificates and the administrator
secret under an ignored acceptance directory; never commit either one.

The broker administrator exists only for Dynamic Security control topics. The
backend MQTT gateway uses a separate application client, and devices receive
separate per-device clients.
