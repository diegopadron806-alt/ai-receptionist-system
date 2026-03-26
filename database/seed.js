/**
 * SEED SCRIPT — creates a demo business for local testing.
 * Run: node database/seed.js
 */
import 'dotenv/config';
import { createClient } from '@supabase/supabase-js';

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY
);

const demoBusiness = {
  name: "Mike's Auto Repair",
  twilio_number: process.env.TWILIO_PHONE_NUMBER || '+15551234567',
  owner_phone: '+15550000001',
  owner_email: 'mike@mikesauto.com',
  industry: 'auto_shop',
  timezone: 'America/Chicago',
  address: '1234 Main St',
  city: 'Dallas',
  state: 'TX',
  zip: '75201',
  website: 'https://mikesauto.com',
  business_hours: {
    mon: { open: '08:00', close: '17:00', closed: false },
    tue: { open: '08:00', close: '17:00', closed: false },
    wed: { open: '08:00', close: '17:00', closed: false },
    thu: { open: '08:00', close: '17:00', closed: false },
    fri: { open: '08:00', close: '17:00', closed: false },
    sat: { open: '09:00', close: '13:00', closed: false },
    sun: { open: '00:00', close: '00:00', closed: true },
  },
  services: [
    'Oil Change',
    'Brake Repair',
    'Tire Rotation',
    'Engine Diagnostics',
    'AC Repair',
    'Transmission Service',
    'Alignment',
    'Battery Replacement',
  ],
  faqs: [
    { q: 'Do you do alignments?', a: 'Yes! Alignments start at $79.' },
    { q: 'How long does an oil change take?', a: 'Usually 30–45 minutes.' },
    { q: 'Do you work on all makes and models?', a: 'Yes, we work on all domestic and foreign vehicles.' },
  ],
  service_area: 'We serve Dallas, Plano, Irving, and surrounding DFW areas.',
  pricing_notes: 'We provide estimates after a quick diagnostic. Oil changes start at $49. We do not quote exact prices by text.',
  plan: 'mvp',
  follow_up_enabled: true,
};

async function seed() {
  console.log('Seeding demo business...');
  const { data, error } = await supabase
    .from('businesses')
    .upsert(demoBusiness, { onConflict: 'twilio_number' })
    .select()
    .single();

  if (error) {
    console.error('Seed failed:', error.message);
    process.exit(1);
  }

  console.log('✅ Demo business created:', data.id, '-', data.name);
}

seed();
