-- ============================================================
-- AI RECEPTIONIST SYSTEM — DATABASE SCHEMA
-- Platform: Supabase (PostgreSQL)
-- Run this in the Supabase SQL editor to set up your database.
-- ============================================================

-- Enable UUID generation
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ────────────────────────────────────────────────────────────
-- BUSINESSES
-- One row per client business you onboard.
-- ────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS businesses (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name                VARCHAR(255) NOT NULL,
  twilio_number       VARCHAR(20)  NOT NULL UNIQUE,  -- The Twilio number assigned to this business
  owner_phone         VARCHAR(20)  NOT NULL,          -- Staff alert destination
  owner_email         VARCHAR(255),
  industry            VARCHAR(100) NOT NULL,          -- auto_shop | barber | hvac | plumbing | towing | lawn | roofing | med_spa | salon | general
  timezone            VARCHAR(100) NOT NULL DEFAULT 'America/Chicago',
  address             TEXT,
  city                VARCHAR(100),
  state               VARCHAR(50),
  zip                 VARCHAR(20),
  website             VARCHAR(255),

  -- Business hours: { "mon": { "open": "08:00", "close": "17:00", "closed": false }, ... }
  -- Days: mon, tue, wed, thu, fri, sat, sun
  business_hours      JSONB NOT NULL DEFAULT '{
    "mon": {"open": "08:00", "close": "17:00", "closed": false},
    "tue": {"open": "08:00", "close": "17:00", "closed": false},
    "wed": {"open": "08:00", "close": "17:00", "closed": false},
    "thu": {"open": "08:00", "close": "17:00", "closed": false},
    "fri": {"open": "08:00", "close": "17:00", "closed": false},
    "sat": {"open": "09:00", "close": "14:00", "closed": false},
    "sun": {"open": "00:00", "close": "00:00", "closed": true}
  }',

  -- AI configuration
  ai_enabled          BOOLEAN NOT NULL DEFAULT true,
  ai_model            VARCHAR(100) DEFAULT 'claude-sonnet-4-6',
  custom_greeting     TEXT,          -- Override the default opening message
  after_hours_message TEXT,          -- Override default after-hours message

  -- Business context fed into AI
  services            JSONB DEFAULT '[]',  -- ["Oil Change", "Brake Repair", ...]
  faqs                JSONB DEFAULT '[]',  -- [{"q": "Do you do alignments?", "a": "Yes, ..."}]
  service_area        TEXT,               -- "We serve Dallas and surrounding areas within 30 miles"
  pricing_notes       TEXT,               -- "Oil changes start at $49. We do not quote exact prices by text."

  -- Features enabled per subscription plan
  plan                VARCHAR(50) NOT NULL DEFAULT 'mvp',  -- mvp | growth | enterprise
  follow_up_enabled   BOOLEAN NOT NULL DEFAULT true,
  review_requests_enabled BOOLEAN NOT NULL DEFAULT false,
  bilingual_enabled   BOOLEAN NOT NULL DEFAULT false,

  active              BOOLEAN NOT NULL DEFAULT true,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ────────────────────────────────────────────────────────────
-- LEADS
-- Every captured prospect. Core revenue metric.
-- ────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS leads (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id           UUID NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,

  -- Contact
  name                  VARCHAR(255),
  phone                 VARCHAR(20) NOT NULL,
  email                 VARCHAR(255),

  -- What they want
  service_requested     TEXT,
  notes                 TEXT,
  urgency               VARCHAR(50) NOT NULL DEFAULT 'normal',  -- low | normal | high | emergency
  appointment_interest  BOOLEAN DEFAULT false,
  preferred_time        TEXT,   -- "tomorrow morning" or "March 28 at 2pm"

  -- Vehicle info (auto shops, towing, mobile mechanics)
  vehicle_year          VARCHAR(10),
  vehicle_make          VARCHAR(100),
  vehicle_model         VARCHAR(100),
  vehicle_issue         TEXT,
  vehicle_drivable      BOOLEAN,

  -- Service location (HVAC, plumbing, lawn, towing)
  service_address       TEXT,

  -- Lead management
  source                VARCHAR(100) NOT NULL DEFAULT 'inbound_sms',  -- missed_call | inbound_sms | social_dm | walk_in
  status                VARCHAR(50) NOT NULL DEFAULT 'new',           -- new | contacted | qualified | booked | won | lost
  hot_lead              BOOLEAN NOT NULL DEFAULT false,
  hot_lead_reason       TEXT,

  -- Compliance
  opted_out             BOOLEAN NOT NULL DEFAULT false,
  opted_out_at          TIMESTAMPTZ,

  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_leads_business_id ON leads(business_id);
CREATE INDEX idx_leads_phone ON leads(phone);
CREATE INDEX idx_leads_status ON leads(status);
CREATE INDEX idx_leads_hot_lead ON leads(hot_lead);

-- ────────────────────────────────────────────────────────────
-- CONVERSATIONS
-- One per unique phone number per business.
-- Tracks the full context of an ongoing exchange.
-- ────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS conversations (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id     UUID NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  lead_id         UUID REFERENCES leads(id),
  phone           VARCHAR(20) NOT NULL,

  -- State machine
  -- active: AI is responding
  -- human_takeover: staff took over, AI is paused
  -- closed: conversation ended (booked, lost, or timed out)
  -- opted_out: STOP received
  status          VARCHAR(50) NOT NULL DEFAULT 'active',
  ai_enabled      BOOLEAN NOT NULL DEFAULT true,

  -- Conversation stage (tracks where we are in the flow)
  -- greeting | qualifying | lead_capture | booking | closed
  stage           VARCHAR(50) NOT NULL DEFAULT 'greeting',

  -- Running context extracted from the conversation (updated as AI extracts info)
  context         JSONB NOT NULL DEFAULT '{}',

  -- Follow-up state
  follow_up_sequence  INTEGER NOT NULL DEFAULT 0,  -- which step we're on (0=not started)
  last_customer_msg_at TIMESTAMPTZ,

  last_message_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  UNIQUE(business_id, phone)
);

CREATE INDEX idx_conversations_business_id ON conversations(business_id);
CREATE INDEX idx_conversations_phone ON conversations(phone);
CREATE INDEX idx_conversations_status ON conversations(status);

-- ────────────────────────────────────────────────────────────
-- MESSAGES
-- Every inbound and outbound message. Full audit trail.
-- ────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS messages (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id   UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  business_id       UUID NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,

  direction         VARCHAR(10) NOT NULL,   -- inbound | outbound
  body              TEXT NOT NULL,
  from_number       VARCHAR(20),
  to_number         VARCHAR(20),

  -- Twilio metadata
  twilio_sid        VARCHAR(100),
  twilio_status     VARCHAR(50),           -- queued | sent | delivered | failed

  -- Classification
  ai_generated      BOOLEAN NOT NULL DEFAULT false,
  message_type      VARCHAR(50) NOT NULL DEFAULT 'sms',  -- sms | missed_call_alert | follow_up | review_request | human

  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_messages_conversation_id ON messages(conversation_id);
CREATE INDEX idx_messages_business_id ON messages(business_id);

-- ────────────────────────────────────────────────────────────
-- FOLLOW_UPS
-- Scheduled outbound messages for lead nurture sequences.
-- ────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS follow_ups (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id   UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  business_id       UUID NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  phone             VARCHAR(20) NOT NULL,

  sequence_step     INTEGER NOT NULL DEFAULT 1,  -- 1=10min, 2=2hr, 3=next day
  message_body      TEXT NOT NULL,
  scheduled_at      TIMESTAMPTZ NOT NULL,
  sent_at           TIMESTAMPTZ,

  -- pending | sent | cancelled (cancelled when customer replies)
  status            VARCHAR(50) NOT NULL DEFAULT 'pending',

  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_follow_ups_scheduled_at ON follow_ups(scheduled_at);
CREATE INDEX idx_follow_ups_status ON follow_ups(status);
CREATE INDEX idx_follow_ups_conversation_id ON follow_ups(conversation_id);

-- ────────────────────────────────────────────────────────────
-- REVIEW_REQUESTS
-- Sent after a job is marked complete. Growth plan feature.
-- ────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS review_requests (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id     UUID NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  lead_id         UUID REFERENCES leads(id),
  phone           VARCHAR(20) NOT NULL,

  review_link     VARCHAR(500),   -- Google Maps or Yelp link
  message_body    TEXT NOT NULL,
  scheduled_at    TIMESTAMPTZ NOT NULL,
  sent_at         TIMESTAMPTZ,

  status          VARCHAR(50) NOT NULL DEFAULT 'pending',  -- pending | sent | failed

  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ────────────────────────────────────────────────────────────
-- OPT_OUTS
-- Compliance log. Never text an opted-out number.
-- ────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS opt_outs (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id     UUID NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  phone           VARCHAR(20) NOT NULL,
  opted_out_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  trigger_word    VARCHAR(50),   -- STOP, CANCEL, QUIT, UNSUBSCRIBE

  UNIQUE(business_id, phone)
);

-- ────────────────────────────────────────────────────────────
-- AUTO-UPDATE updated_at TRIGGERS
-- ────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION update_updated_at_column()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ language 'plpgsql';

CREATE TRIGGER update_businesses_updated_at
  BEFORE UPDATE ON businesses
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

CREATE TRIGGER update_leads_updated_at
  BEFORE UPDATE ON leads
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

CREATE TRIGGER update_conversations_updated_at
  BEFORE UPDATE ON conversations
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- ────────────────────────────────────────────────────────────
-- ROW-LEVEL SECURITY (enable after initial setup)
-- ────────────────────────────────────────────────────────────
-- ALTER TABLE businesses ENABLE ROW LEVEL SECURITY;
-- ALTER TABLE leads ENABLE ROW LEVEL SECURITY;
-- ALTER TABLE conversations ENABLE ROW LEVEL SECURITY;
-- ALTER TABLE messages ENABLE ROW LEVEL SECURITY;
