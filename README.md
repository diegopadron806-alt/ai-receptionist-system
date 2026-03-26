# AI Receptionist System

**An AI-powered front desk, lead capture, and customer growth engine for local businesses.**

Built for agencies that want to sell a plug-and-play AI communication system to local service businesses — auto shops, barbers, HVAC companies, towing, plumbing, salons, and more.

---

## What This System Does

When a customer calls or texts a local business, this system:

- **Answers instantly** — even at 2 AM, even when the owner is with another customer
- **Captures the lead** — name, service needed, urgency, vehicle info, location
- **Qualifies them automatically** — using industry-specific conversation flows
- **Alerts the business** — instant SMS to the owner for hot leads
- **Follows up** — automatically at 10 min, 2 hours, and next day if no reply
- **Stays compliant** — STOP/CANCEL opt-out handling built in
- **Hands off to humans** — staff can take over any conversation at any time

---

## System Architecture

```
Customer Call/Text
       │
       ▼
   Twilio (SMS/Voice)
       │
       ▼
  Express Webhooks
  /webhooks/sms/inbound        ← Customer texts
  /webhooks/voice/inbound      ← Customer calls (TwiML response)
  /webhooks/voice/status       ← Missed call detection
       │
       ▼
  Business Lookup (Supabase)
  → Check opt-out
  → Get/create conversation + lead
  → Load message history
       │
       ▼
  Business Hours Check
  → Is open? → Normal greeting
  → Is closed? → After-hours greeting
       │
       ▼
  AI Conversation Engine (Claude)
  → Industry-specific system prompt
  → Generate response (max 300 tokens)
  → Extract lead data (Haiku model)
  → Detect hot lead signals
       │
       ▼
  Response Sent (Twilio SMS)
       │
       ├── Save messages to DB
       ├── Update lead record
       ├── Update conversation context
       ├── Schedule follow-ups (node-cron)
       └── Alert staff if hot lead (SMS + email)
```

---

## Project Structure

```
ai-receptionist-system/
├── server.js                          # Entry point
├── package.json
├── .env.example                       # Copy to .env
├── database/
│   ├── schema.sql                     # Run in Supabase SQL editor
│   └── seed.js                        # Demo business data
└── src/
    ├── ai/
    │   ├── conversationEngine.js      # Claude API calls, response generation
    │   └── prompts/
    │       ├── base.js                # System prompt builder
    │       └── industries/
    │           ├── autoShop.js        # Auto repair, tire, mechanic
    │           ├── barber.js          # Barber, salon, med spa
    │           ├── hvac.js            # HVAC, plumbing, electrical, roofing
    │           ├── towing.js          # Towing, roadside assistance
    │           └── general.js         # Fallback for all other industries
    ├── routes/
    │   ├── webhooks.js                # Twilio webhook handlers
    │   └── api.js                     # REST API for dashboard/admin
    ├── services/
    │   ├── supabase.js                # DB client (singleton)
    │   ├── smsService.js              # Twilio SMS sending
    │   ├── leadService.js             # Lead/conversation/message CRUD
    │   └── notificationService.js     # Staff alerts (SMS + email)
    ├── middleware/
    │   └── twilioSignature.js         # Webhook security validation
    ├── jobs/
    │   └── followUpScheduler.js       # Follow-up + review request cron jobs
    └── utils/
        ├── businessHours.js           # Is the business open right now?
        ├── hotLeadDetector.js         # Detect urgent/high-value leads
        ├── optOutHandler.js           # STOP/CANCEL compliance
        ├── phoneUtils.js              # E.164 normalization
        └── logger.js                  # Winston structured logging
```

---

## Quick Start

### 1. Clone & Install

```bash
git clone https://github.com/your-repo/ai-receptionist-system
cd ai-receptionist-system
npm install
```

### 2. Set Up Environment

```bash
cp .env.example .env
# Fill in your Twilio, Anthropic, Supabase, and Resend credentials
```

### 3. Set Up Database

1. Create a free project at [supabase.com](https://supabase.com)
2. Open the SQL editor
3. Paste and run the contents of `database/schema.sql`
4. Run `node database/seed.js` to create a demo business

### 4. Configure Twilio

In your [Twilio console](https://console.twilio.com):

**Phone Number → SMS Webhook:**
```
POST https://yourdomain.com/webhooks/sms/inbound
```

**Phone Number → Voice Webhook:**
```
POST https://yourdomain.com/webhooks/voice/inbound
```

**Phone Number → Voice Status Callback:**
```
POST https://yourdomain.com/webhooks/voice/status
```

### 5. Run Locally

```bash
npm run dev
```

For local webhook testing, use [ngrok](https://ngrok.com):
```bash
ngrok http 3000
# Copy the HTTPS URL and set it in Twilio + BASE_URL in .env
```

### 6. Deploy to Railway

```bash
# Install Railway CLI
npm install -g @railway/cli

# Deploy
railway login
railway init
railway up
```

Set all env variables in Railway's dashboard.

---

## API Reference

All API endpoints require:
```
Authorization: Bearer YOUR_WEBHOOK_SECRET
```

### Businesses

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/businesses` | List all businesses |
| POST | `/api/businesses` | Create a new business |
| PATCH | `/api/businesses/:id` | Update business config |
| GET | `/api/businesses/:id/analytics` | Dashboard stats |
| GET | `/api/businesses/:id/leads` | List leads |
| GET | `/api/businesses/:id/conversations` | List conversations |

### Leads

| Method | Endpoint | Description |
|--------|----------|-------------|
| PATCH | `/api/leads/:id` | Update lead status/notes |
| POST | `/api/leads/:id/review-request` | Trigger a review request |

### Conversations

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/conversations/:id/messages` | Full message thread |
| POST | `/api/conversations/:id/takeover` | Pause AI, human takes over |
| POST | `/api/conversations/:id/resume-ai` | Re-enable AI |
| POST | `/api/conversations/:id/send` | Send manual message as business |

---

## Creating a New Client Business

```bash
curl -X POST https://yourdomain.com/api/businesses \
  -H "Authorization: Bearer YOUR_SECRET" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Dallas Auto Repair",
    "twilio_number": "+15551234567",
    "owner_phone": "+15559876543",
    "owner_email": "owner@dallasauto.com",
    "industry": "auto_shop",
    "timezone": "America/Chicago",
    "address": "1234 Main St",
    "city": "Dallas",
    "state": "TX",
    "services": ["Oil Change", "Brake Repair", "Tire Rotation", "Engine Diagnostics"],
    "business_hours": {
      "mon": {"open": "08:00", "close": "17:00", "closed": false},
      "tue": {"open": "08:00", "close": "17:00", "closed": false},
      "wed": {"open": "08:00", "close": "17:00", "closed": false},
      "thu": {"open": "08:00", "close": "17:00", "closed": false},
      "fri": {"open": "08:00", "close": "17:00", "closed": false},
      "sat": {"open": "09:00", "close": "13:00", "closed": false},
      "sun": {"open": "00:00", "close": "00:00", "closed": true}
    },
    "plan": "mvp"
  }'
```

---

## Supported Industries

| Industry Slug | Description |
|--------------|-------------|
| `auto_shop` | Auto repair, tire shop |
| `tire_shop` | Tire-only shops |
| `mobile_mechanic` | Mobile mechanic |
| `dealership` | Car dealerships |
| `barber` | Barbershops |
| `salon` | Hair salons |
| `med_spa` | Medical spas |
| `hvac` | HVAC companies |
| `plumbing` | Plumbers |
| `electrician` | Electricians |
| `roofing` | Roofing contractors |
| `towing` | Towing companies |
| `roadside` | Roadside assistance |
| `lawn` | Lawn care / landscaping |
| `construction` | General contractors |
| `general` | Any other service business |

---

## Human Takeover

Any staff member can take over a conversation at any time:

1. When the AI sends an escalation alert, it shows "Reply AGENT to take over"
2. The business owner replies to the customer's thread from any SMS app
3. To re-enable AI: call `POST /api/conversations/:id/resume-ai`

---

## Follow-Up Sequence

If a customer doesn't reply after the first message:

| Step | Delay | Example Message |
|------|-------|-----------------|
| 1 | 10 minutes | "Hey! Just checking in — did you still need help?" |
| 2 | 2 hours | "Hi, just wanted to make sure your message didn't slip through..." |
| 3 | ~22 hours | "Last check-in from [Business]. Still happy to help!" |

Follow-ups are **automatically cancelled** the moment a customer replies.

---

## TCPA Compliance

- **STOP**, **CANCEL**, **QUIT**, **END**, **UNSUBSCRIBE** → immediately opt out
- **START** → opt back in
- Opt-outs are stored in the `opt_outs` table
- Opted-out numbers never receive follow-ups or review requests
- Twilio also handles opt-outs at the carrier level

---

## Tech Stack

| Layer | Technology |
|-------|------------|
| Runtime | Node.js 20 (ES Modules) |
| Framework | Express.js |
| AI | Claude API (claude-sonnet-4-6) |
| Database | Supabase (PostgreSQL) |
| SMS/Voice | Twilio |
| Email Alerts | Resend |
| Job Scheduling | node-cron |
| Logging | Winston |
| Deployment | Railway |

---

## Roadmap — Version 2 (Upsell Features)

- [ ] Bilingual support (English/Spanish)
- [ ] Call transcription (Twilio Media Streams)
- [ ] Calendar integration (Calendly/Cal.com API)
- [ ] AI memory (per-customer context across conversations)
- [ ] Multi-location support
- [ ] Instagram/Facebook DM automation
- [ ] CRM dashboard (React frontend)
- [ ] Analytics and reporting
- [ ] Ad tracking (UTM → lead attribution)
- [ ] Reactivation campaigns
- [ ] Service reminders

---

## Agency Pricing Guide

### What to Charge Your Clients

**MVP Plan — $297/mo + $497 setup**
- 1 business number
- Missed call text-back
- AI auto-reply
- Lead capture
- Hot lead alerts
- Follow-up sequences
- Opt-out handling

**Growth Plan — $497/mo + $997 setup**
- Everything in MVP
- Review request automation
- Calendar integration
- Bilingual support
- Email notifications
- Priority support

**Enterprise Plan — $997/mo + $1,997 setup**
- Everything in Growth
- Multi-location
- Call transcription
- Custom CRM dashboard
- Social media DM automation
- Monthly strategy calls

### Your Costs Per Client (Estimated)

| Cost | Monthly |
|------|---------|
| Twilio (1 number + SMS) | ~$10–30 |
| Anthropic Claude API | ~$5–20 |
| Supabase (shared) | ~$1–5 |
| Railway (shared) | ~$2–5 |
| **Total** | **~$20–60** |

**Margin on MVP plan:** $297 − $50 avg = **~$247/client/month**

At 20 clients: **~$5,000/month recurring revenue** on MVP plan alone.

### ROI Script for Sales Calls

> "If you're spending $1,500/month on Google Ads and missing 40% of your calls, that's $600/month in wasted ad spend. Our system pays for itself the first week it captures a single job you would have lost. Most shops tell us they book 3–5 extra jobs in the first 30 days."

### Sales Objections & Responses

**"I already have voicemail."**
> "Voicemail gets callbacks maybe 30% of the time. Our system texts them back in 60 seconds and starts a conversation. Big difference."

**"My customers call, they don't text."**
> "Exactly — and when you miss that call, they text the next shop. Our system catches them before they do."

**"I don't have time to manage another tool."**
> "That's the point — you don't manage it. It runs itself. You only get notified when a hot lead needs your attention."

**"Is it really AI or just auto-replies?"**
> "It's Claude — the same AI that millions of professionals use. It has full conversations, understands what customers need, and adapts to your specific business."

**"What if a customer gets upset talking to a robot?"**
> "It never identifies itself as a robot unless asked directly. And the moment a customer wants a human, it alerts you immediately and hands off. You're always in control."

---

## Outreach Script (Cold DM/Text to Business Owner)

```
Hey [Name]! Quick question — when you miss a call at [Business Name],
what happens to that customer?

Most of them call your competitor next.

We built an AI system that texts them back in 60 seconds, qualifies
them, and alerts you if it's urgent. Completely automatic.

Worth a 10-minute call to see if it fits? No pressure.
```

---

## Landing Page Copy

**Headline:**
> Stop Losing Customers to Missed Calls

**Subheadline:**
> Your AI front desk answers 24/7, captures every lead, and notifies you when a job is hot — even while you're under the hood.

**Problem Section:**
> Every missed call is a potential job gone to your competitor.
> Every slow reply costs you money.
> Every missed follow-up is a customer you'll never see again.

**Solution Section:**
> We install an AI receptionist for your business that:
> - Texts back missed calls within 60 seconds
> - Answers questions about your services 24/7
> - Captures the customer's name, vehicle, and what they need
> - Alerts you instantly for urgent jobs
> - Follows up automatically if they don't reply
> - Never lets a lead slip through the cracks

**CTA:**
> Book a free 15-minute demo → See it reply to a real text in real time

---

## License

MIT — build your agency, sell your clients, own your code.
