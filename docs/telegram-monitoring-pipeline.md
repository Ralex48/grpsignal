# Telegram Monitoring Pipeline

This document describes the current runtime flow for Telegram Web monitoring.

```mermaid
flowchart LR
  User["User chooses groups and filters"] --> Extension["Chrome extension"]
  Telegram["Telegram Web"] --> Extension
  Extension --> HelperApi["Workspace Helper localhost API"]
  HelperApi --> Helper["Workspace Helper"]
  Helper --> Access["Signed entitlement check"]
  Helper --> History["Local source history"]
  History --> Reports["Local reports and exports"]
  History --> AiReview["Optional AI Review"]
  Website["grpsignal.com account"] --> Activation["One-click device activation"]
  Activation --> Helper
```

## Runtime Steps

1. The user opens Telegram Web and chooses which groups to monitor.
2. The extension applies group-specific keywords, excluded words, match mode,
   and price filters.
3. The extension asks Workspace Helper whether monitoring is allowed.
4. Helper verifies its signed local entitlement and online refresh state.
5. Matching Telegram observations are sent to Helper through the localhost API.
6. Helper deduplicates and stores source history locally.
7. Reports and exports are generated from local source history.
8. Optional AI Review can classify or summarize saved matches using configured
   AI settings.

## Access Control

The extension does not own licensing. It sends monitoring status and candidate
matches only after Helper says the device is allowed to monitor.

Helper access can be activated in two ways:

- One-click activation from the website using a short-lived one-time ticket.
- Manual license-key activation for fallback and support.

## Data Handling

- Telegram monitoring happens in the user's browser.
- Workspace data and reports live in the local Helper storage.
- The localhost API binds to `127.0.0.1` and requires a pairing token.
- Source content is not uploaded to grpsignal by default.
- Support sharing and exports are explicit user actions.

## Extension And Helper Responsibilities

The extension observes Telegram Web, applies lightweight filters, and forwards
eligible observations to Helper. Helper owns local storage, reports, access
state, pairing, AI Review configuration, and device activation.

grpsignal is not affiliated with Telegram.
