# Workspace Helper Activation Automation

This change automates the Workspace Helper activation process.

Before this flow, a user had to copy a license key from the website, open the
desktop Helper, paste the key manually, and activate the device.

After this flow, the user can activate Helper from the account page in one
click. The website creates a short-lived activation ticket, opens
`grpsignal://activate?ticket=...`, and Helper redeems the ticket, stores the
signed entitlement locally, and shows active access.

Manual license-key activation remains available as a fallback.

## Interactive Workflow

Open the standalone workflow page:

[Workspace Helper activation automation](workspace-helper-activation-automation.html)

## Request Flow

```mermaid
sequenceDiagram
  actor User
  participant Website as grpsignal.com account page
  participant Tickets as Supabase create-activation-ticket
  participant OS as OS protocol handler
  participant Helper as Workspace Helper
  participant Redeem as Supabase redeem-activation-ticket
  participant Store as Local entitlement storage

  User->>Website: Click "Activate Helper on this device"
  Website->>Tickets: Request one-time activation ticket
  Tickets-->>Website: Return short-lived ticket
  Website->>OS: Open grpsignal://activate?ticket=...
  OS->>Helper: Launch or focus Helper with deep link
  Helper->>Redeem: Redeem ticket with device_id and device_name
  Redeem-->>Helper: Return signed entitlement
  Helper->>Store: Save entitlement locally
  Helper-->>User: Show active access
```

## Implementation Notes

- Tickets are random, one-time-use, short-lived, and stored hashed in Supabase.
- Tickets do not contain license keys or entitlement data.
- Ticket redemption is bound to the authenticated website user/license where possible.
- Helper sends `device_id` and `device_name` when redeeming a ticket.
- Supabase returns the same signed entitlement shape used by the existing
  license activation flow.
- The browser extension does not handle licensing. Extension-only Telegram
  monitoring stays local and free; Helper-backed sync, reports, AI Review, and
  device access use Helper's signed entitlement.
- Manual key activation remains in Helper for fallback and support cases.
