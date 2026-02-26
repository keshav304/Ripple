import 'dotenv/config';

export const config = {
  db: {
    connectionString: process.env.DATABASE_URL || 'postgresql://ripple:ripple@localhost:5432/ripple',
  },
  auth: {
    jwtSecret: (() => {
      const secret = process.env.JWT_SECRET;
      if (!secret && process.env.NODE_ENV === 'production') {
        throw new Error('JWT_SECRET environment variable is required in production. Set a strong, unique secret.');
      }
      return secret || 'change-me-in-production-please';
    })(),
    jwtExpiresIn: process.env.JWT_EXPIRES_IN || '7d',
  },
  server: {
    port: parseInt(process.env.PORT || '3001', 10),
    host: process.env.HOST || '0.0.0.0',
    nodeEnv: process.env.NODE_ENV || 'development',
  },
  notifications: {
    digestCron: process.env.DIGEST_CRON || '0 9 * * *',
    stalenessThresholdDays: parseInt(process.env.STALENESS_THRESHOLD_DAYS || '5', 10),
  },
} as const;
