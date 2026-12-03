# Security Policy

## Reporting a vulnerability

Sign in to GitHub and choose **Report a vulnerability** on the GAIA Framework repository's
**Security and quality** tab. [Open a private report](https://github.com/gaia-framework/gaia-framework/security/advisories/new)

If the form is unavailable, email [contact@gaiaframework.com](mailto:contact@gaiaframework.com)
with the subject **GAIA security report** and ask for a private reporting channel. Keep the
initial email limited to that request.

In the private report, include the affected package or image, its version, commit or image
digest, the observed impact, and steps to reproduce it using test data. Remove credentials,
private workspace contents and identifying details from logs. Keep technical details in the
private channel while maintainers investigate.

## Scope

This policy covers the backend, web clients, SDKs, CLI and container images built from this repository.

## Computers host privileges

Install the trusted machine agent on a dedicated execution VM. It runs as root to read the
operator's protected enrollment and identity files, manage ownership on the retained workspace
disk, and start and stop workspace containers through the VM's Docker daemon. Access to that
daemon grants control of the VM. Workspace containers run separately and receive neither the
management socket nor the agent's credentials. [Host-agent deployment and privileges](apps/workspace-machine-agent/deploy/compose/README.md#privilege-and-lifecycle)

## Known issue in the Firefox workspace image

As of November 28, 2026, the Debian 13 Firefox workspace image includes
`libxml2` version `2.12.7+dfsg+really2.9.14-2.1+deb13u3`, affected by CVE-2026-6653.
An application that processes untrusted XML with the affected parser can crash. Debian has
no fixed Trixie package at this date. Operators who need to process untrusted XML should use a
patched parser for that work. When Debian ships a fix, rebuild and verify the workspace image
and update the image pinned by the desktop profile. [Debian advisory and fixed versions](https://security-tracker.debian.org/tracker/CVE-2026-6653)

## Disclosure

Maintainers will review a reproducible report and coordinate a fix before public disclosure.
Please give them a chance to investigate before discussing the issue in public.
