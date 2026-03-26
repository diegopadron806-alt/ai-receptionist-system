/**
 * AI RECEPTIONIST SYSTEM — SERVER ENTRY POINT
 *
 * Starts the Express server, registers all routes,
 * and boots the background job workers.
 */

import 'dotenv/config';
import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import rateLimit from 'express-rate-limit';

import webhookRoutes from './src/routes/webhooks.js';
import apiRoutes from './src/routes/api.js';
import { startFollowUpWorker } from './src/jobs/followUpScheduler.js';
import logger from './src/utils/logger.js';

const app = express();
const PORT = process.env.PORT || 3000;

// ─────────────────────────────────────────────────────────────
// SECURITY MIDDLEWARE
// ─────────────────────────────────────────────────────────────
app.use(helmet());
app.set('trust proxy', 1); // Required behind Railway/Render reverse proxy

// Rate limiting — prevent abuse
const limiter = rateLimit({
  windowMs: 1 * 60 * 1000, // 1 minute
  max: 120,                  // 120 requests per minute
  message: { error: 'Too many requests' },
  standardHeaders: true,
  legacyHeaders: false,
});
app.use(limiter);

// CORS — restrict to your own domains in production
app.use(cors({
  origin: process.env.NODE_ENV === 'production'
    ? [process.env.BASE_URL].filter(Boolean)
    : '*',
}));

// ─────────────────────────────────────────────────────────────
// BODY PARSERS
// Twilio sends application/x-www-form-urlencoded for webhooks.
// Our API accepts JSON.
// ─────────────────────────────────────────────────────────────
app.use('/webhooks', express.urlencoded({ extended: false }));
app.use('/api', express.json());

// ─────────────────────────────────────────────────────────────
// ROUTES
// ─────────────────────────────────────────────────────────────
app.use('/webhooks', webhookRoutes);
app.use('/api', apiRoutes);

// Root health check (no auth)
app.get('/', (req, res) => {
  res.json({
    service: 'AI Receptionist System',
    status: 'running',
    version: '1.0.0',
    timestamp: new Date().toISOString(),
  });
});

// 404 handler
app.use((req, res) => {
  res.status(404).json({ error: 'Not found' });
});

// Global error handler
app.use((err, req, res, next) => {
  logger.error('Unhandled error', { error: err.message, stack: err.stack });
  res.status(500).json({ error: 'Internal server error' });
});

// ─────────────────────────────────────────────────────────────
// STARTUP
// ─────────────────────────────────────────────────────────────
function validateEnv() {
  const required = [
    'TWILIO_ACCOUNT_SID',
    'TWILIO_AUTH_TOKEN',
    'TWILIO_PHONE_NUMBER',
    'ANTHROPIC_API_KEY',
    'SUPABASE_URL',
    'SUPABASE_SERVICE_ROLE_KEY',
    'WEBHOOK_SECRET',
  ];

  const missing = required.filter(key => !process.env[key]);
  if (missing.length > 0) {
    logger.error(`Missing required environment variables: ${missing.join(', ')}`);
    process.exit(1);
  }
}

app.listen(PORT, () => {
  validateEnv();

  logger.info(`AI Receptionist System started`, {
    port: PORT,
    env: process.env.NODE_ENV || 'development',
    base_url: process.env.BASE_URL || `http://localhost:${PORT}`,
  });

  logger.info('Webhook endpoints:', {
    sms: `POST /webhooks/sms/inbound`,
    voice_inbound: `POST /webhooks/voice/inbound`,
    voice_status: `POST /webhooks/voice/status`,
  });

  // Start background workers
  startFollowUpWorker();
});

export default app;
