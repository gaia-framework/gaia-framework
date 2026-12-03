---
sidebar_position: 0
---

# Architecture overview

GAIA clients send HTTP requests to the backend and subscribe to realtime events. The backend persists identity, conversations and Runs; dispatches work to model, tool and media providers; and returns progress and results to the client. Applications can use the stock backend or compose their own with `@gaia-framework/backend-core`.

## Where code belongs

- **Modules** own business domains such as authentication, users and connected devices. Domain models and application services define behaviour and the ports they require.
- **Core** contains framework capabilities shared across domains, including chat execution, embeddings and media.
- **Infrastructure** connects ports to concrete HTTP, storage, model and messaging adapters. The composition root selects implementations at startup.
- **Shared** contains small, dependency-light contracts used across boundaries.

Start with [backend architecture](./backend-architecture.md) for dependency rules, startup and extension points. See [events and notifications](./user-events-and-notifications.md) for delivery contracts, [scheduled tasks](./tasks.md) for background work, and [Computers](./computers-management.md) for persistent execution environments.
