---
name: Guest Service Desk & Operations (Rannkly Alternative)
description: Planned in-house guest service desk with static in-room QR catalog, staff voice-to-ticket logging, SLA timers, auto-routing, and live ticking operations board.
type: feature
---

# Guest Service Desk & Operations (Rannkly Alternative)

Planned native implementation (not built yet; on the pending-items tracker) of guest request operations replacing external SaaS (Rannkly Desk).

## Architecture & Modules
1. **In-Room Static QR Catalog:**
   - Static room-level QR codes (e.g., Room 201) linking to quick service ordering (towels, water, dental kit, housekeeping, maintenance).
   - Auto-attaches to live booking/guest details if room is currently occupied.
2. **Voice-to-Ticket AI (Front Desk / Staff):**
   - 1-tap mic button on mobile and desktop PMS.
   - Natural voice capture in English, Telugu, or Hindi (e.g. "Room 304 needs two water bottles").
   - AI automatically parses room number, category, priority, and assigns department.
3. **SLA Countdown & Timers:**
   - Standard resolution target times per category (e.g., 10m amenities, 30m maintenance).
   - Live countdown clocks and visual breach indicators (turning amber/red).
4. **Department Auto-Routing:**
   - Cleaning/linen -> Housekeeping queue.
   - AC/plumbing/electrical -> Maintenance work orders.
   - Billing/inquiries -> Front Desk.
5. **Live Operations Board:**
   - Central ticking board showing open, in-progress, and breached service tickets with audio chimes.
   - Direct tie-in with existing Complaints and Housekeeping engines (zero duplicate DB tables).
