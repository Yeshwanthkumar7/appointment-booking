import { afterAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { env, parseEnv } from '../src/config/env.js';
import { INTERNAL_PROXY_HEADER, PROXY_CLIENT_IP_HEADER } from '../src/lib/client-ip.js';
import { prisma } from '../src/lib/prisma.js';
import { redis } from '../src/lib/redis.js';
import { runProductionDemoSeed } from '../src/lib/demo-seed.js';
import { assertSafeSeedEnvironment, runSeed } from '../prisma/seed.js';

const createdEmails: string[] = [];

async function getCsrf(agent: ReturnType<typeof request.agent>): Promise<string> {
  const res = await agent.get('/api/auth/csrf');
  expect(res.status).toBe(200);
  expect(typeof res.body.csrfToken).toBe('string');
  return res.body.csrfToken as string;
}

describe('Phase 2: Authentication and Security', () => {
  const app = createApp();

  afterAll(async () => {
    if (createdEmails.length > 0) {
      await prisma.user.deleteMany({
        where: { email: { in: createdEmails } },
      });
    }
    await prisma.$disconnect();
    if (redis.status !== 'end') {
      await redis.quit().catch(() => undefined);
    }
  });

  it('sets Helmet security headers', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('SAMEORIGIN');
  });

  it('registers a user, sets HTTP-only SameSite=Lax cookie, and resolves /api/auth/me', async () => {
    const agent = request.agent(app);
    const csrfToken = await getCsrf(agent);
    const email = `customer-${Date.now()}@example.com`;
    createdEmails.push(email);

    const registerRes = await agent
      .post('/api/auth/register')
      .set('x-csrf-token', csrfToken)
      .send({
        name: 'Ananya Rao',
        email: `  ${email.toUpperCase()} `,
        password: 'StrongPassword123!',
        role: 'CUSTOMER',
      });

    expect(registerRes.status).toBe(201);
    expect(registerRes.body.user).toMatchObject({
      name: 'Ananya Rao',
      email,
      role: 'CUSTOMER',
    });
    expect(registerRes.body.user.passwordHash).toBeUndefined();

    const cookies = registerRes.headers['set-cookie'];
    expect(Array.isArray(cookies)).toBe(true);
    const sidCookie = (cookies as unknown as string[]).find((c) => c.startsWith('apb_sid='));
    expect(sidCookie).toBeDefined();
    expect(sidCookie).toContain('HttpOnly');
    expect(sidCookie).toContain('SameSite=Lax');

    const meRes = await agent.get('/api/auth/me');
    expect(meRes.status).toBe(200);
    expect(meRes.body.user).toMatchObject({
      email,
      role: 'CUSTOMER',
    });
  });

  it('rejects duplicate email registration with 409', async () => {
    const agent = request.agent(app);
    const csrfToken = await getCsrf(agent);
    const email = `dup-${Date.now()}@example.com`;
    createdEmails.push(email);

    const first = await agent
      .post('/api/auth/register')
      .set('x-csrf-token', csrfToken)
      .send({
        name: 'First Owner',
        email,
        password: 'StrongPassword123!',
        role: 'OWNER',
      });
    expect(first.status).toBe(201);

    const second = await agent
      .post('/api/auth/register')
      .set('x-csrf-token', csrfToken)
      .send({
        name: 'Second Owner',
        email: email.toUpperCase(),
        password: 'StrongPassword123!',
        role: 'OWNER',
      });
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('EMAIL_TAKEN');
  });

  it('rejects wrong passwords and unknown emails with 401', async () => {
    const agent = request.agent(app);
    const csrfToken = await getCsrf(agent);
    const email = `login-test-${Date.now()}@example.com`;
    createdEmails.push(email);

    await agent
      .post('/api/auth/register')
      .set('x-csrf-token', csrfToken)
      .send({
        name: 'Login User',
        email,
        password: 'CorrectPassword123!',
        role: 'CUSTOMER',
      });

    const wrongPass = await agent
      .post('/api/auth/login')
      .set('x-csrf-token', csrfToken)
      .send({
        email,
        password: 'WrongPassword999!',
      });
    expect(wrongPass.status).toBe(401);
    expect(wrongPass.body.error.code).toBe('INVALID_CREDENTIALS');

    const unknownEmail = await agent
      .post('/api/auth/login')
      .set('x-csrf-token', csrfToken)
      .send({
        email: 'nobody@example.com',
        password: 'CorrectPassword123!',
      });
    expect(unknownEmail.status).toBe(401);
    expect(unknownEmail.body.error.code).toBe('INVALID_CREDENTIALS');
  });

  it('rejects missing or invalid CSRF tokens on state-changing requests with 403', async () => {
    const email = `csrf-${Date.now()}@example.com`;
    createdEmails.push(email);

    // 1. Missing cookie and header
    const missingBoth = await request(app).post('/api/auth/login').send({
      email,
      password: 'Password123!',
    });
    expect(missingBoth.status).toBe(403);
    expect(missingBoth.body.error.code).toBe('CSRF_INVALID');

    // 2. Cookie present, header missing
    const agent = request.agent(app);
    const csrfToken = await getCsrf(agent);
    const missingHeader = await agent.post('/api/auth/login').send({
      email,
      password: 'Password123!',
    });
    expect(missingHeader.status).toBe(403);
    expect(missingHeader.body.error.code).toBe('CSRF_INVALID');

    // 3. Invalid/tampered header token
    const invalidHeader = await agent
      .post('/api/auth/login')
      .set('x-csrf-token', `${csrfToken}tampered`)
      .send({
        email,
        password: 'Password123!',
      });
    expect(invalidHeader.status).toBe(403);
    expect(invalidHeader.body.error.code).toBe('CSRF_INVALID');
  });

  it('ends the Redis session on logout and rejects replayed session cookies', async () => {
    const agent = request.agent(app);
    const csrfToken = await getCsrf(agent);
    const email = `logout-${Date.now()}@example.com`;
    createdEmails.push(email);

    const regRes = await agent
      .post('/api/auth/register')
      .set('x-csrf-token', csrfToken)
      .send({
        name: 'Logout User',
        email,
        password: 'StrongPassword123!',
        role: 'CUSTOMER',
      });
    expect(regRes.status).toBe(201);

    const rawSetCookie = (regRes.headers['set-cookie'] as unknown as string[]).find((c) =>
      c.startsWith('apb_sid='),
    );
    expect(rawSetCookie).toBeDefined();
    const capturedSidPair = rawSetCookie!.split(';')[0];

    // Before logout: cookie works
    const beforeLogout = await request(app).get('/api/auth/me').set('Cookie', capturedSidPair);
    expect(beforeLogout.status).toBe(200);

    // Logout
    const logoutRes = await agent.post('/api/auth/logout').set('x-csrf-token', csrfToken);
    expect(logoutRes.status).toBe(200);
    expect(logoutRes.body).toEqual({ ok: true });

    // Agent no longer authenticated
    const meAfterLogout = await agent.get('/api/auth/me');
    expect(meAfterLogout.status).toBe(401);

    // Replaying the previously captured session cookie must also fail (Redis deleted)
    const replayRes = await request(app).get('/api/auth/me').set('Cookie', capturedSidPair);
    expect(replayRes.status).toBe(401);
  });

  it('rate limits excessive authentication attempts with 429', async () => {
    const limitedApp = createApp();
    const agent = request.agent(limitedApp);
    const csrfToken = await getCsrf(agent);

    for (let i = 0; i < 15; i += 1) {
      const res = await agent
        .post('/api/auth/login')
        .set('x-csrf-token', csrfToken)
        .send({
          email: 'ratelimit-nonexistent@example.com',
          password: 'WrongPassword123!',
        });
      expect(res.status).toBe(401);
    }

    const blocked = await agent
      .post('/api/auth/login')
      .set('x-csrf-token', csrfToken)
      .send({
        email: 'ratelimit-nonexistent@example.com',
        password: 'WrongPassword123!',
      });
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('RATE_LIMITED');
  });

  it('cannot bypass rate limiting with a fake X-Forwarded-For header', async () => {
    const limitedApp = createApp();
    const agent = request.agent(limitedApp);
    const csrfToken = await getCsrf(agent);

    for (let i = 0; i < 15; i += 1) {
      const res = await agent
        .post('/api/auth/login')
        .set('x-csrf-token', csrfToken)
        .set('x-forwarded-for', `198.51.100.${i + 1}`)
        .send({
          email: 'spoof-test@example.com',
          password: 'WrongPassword123!',
        });
      expect(res.status).toBe(401);
    }

    const blocked = await agent
      .post('/api/auth/login')
      .set('x-csrf-token', csrfToken)
      .set('x-forwarded-for', '203.0.113.99')
      .send({
        email: 'spoof-test@example.com',
        password: 'WrongPassword123!',
      });
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('RATE_LIMITED');
  });

  it('isolates rate limits per client IP behind the Next.js proxy and blocks leftmost XFF spoofing', async () => {
    const proxiedApp = createApp();
    const agentA = request.agent(proxiedApp);
    const csrfA = await getCsrf(agentA);

    for (let i = 0; i < 15; i += 1) {
      const res = await agentA
        .post('/api/auth/login')
        .set('x-csrf-token', csrfA)
        .set(INTERNAL_PROXY_HEADER, env.INTERNAL_PROXY_SECRET)
        .set('x-forwarded-for', '203.0.113.10')
        .send({
          email: 'proxy-user-a@example.com',
          password: 'WrongPassword123!',
        });
      expect(res.status).toBe(401);
    }

    // User A is now rate-limited, even if they prepend a fake IP on the left
    const userABlocked = await agentA
      .post('/api/auth/login')
      .set('x-csrf-token', csrfA)
      .set(INTERNAL_PROXY_HEADER, env.INTERNAL_PROXY_SECRET)
      .set('x-forwarded-for', '198.51.100.77, 203.0.113.10')
      .send({
        email: 'proxy-user-a@example.com',
        password: 'WrongPassword123!',
      });
    expect(userABlocked.status).toBe(429);

    // User B behind the same Next.js proxy has their own bucket and is NOT blocked
    const agentB = request.agent(proxiedApp);
    const csrfB = await getCsrf(agentB);
    const userBAttempt = await agentB
      .post('/api/auth/login')
      .set('x-csrf-token', csrfB)
      .set(INTERNAL_PROXY_HEADER, env.INTERNAL_PROXY_SECRET)
      .set('x-forwarded-for', '203.0.113.20')
      .send({
        email: 'proxy-user-b@example.com',
        password: 'WrongPassword123!',
      });
    expect(userBAttempt.status).toBe(401);
  });

  it('always issues a new session ID on login and invalidates the previous session', async () => {
    const agent = request.agent(app);
    const csrfToken = await getCsrf(agent);
    const email = `rotate-${Date.now()}@example.com`;
    createdEmails.push(email);

    await agent
      .post('/api/auth/register')
      .set('x-csrf-token', csrfToken)
      .send({
        name: 'Session Rotate User',
        email,
        password: 'StrongPassword123!',
        role: 'CUSTOMER',
      });

    const login1 = await agent
      .post('/api/auth/login')
      .set('x-csrf-token', csrfToken)
      .send({ email, password: 'StrongPassword123!' });
    expect(login1.status).toBe(200);
    const sid1 = (login1.headers['set-cookie'] as unknown as string[])
      .find((c) => c.startsWith('apb_sid='))!
      .split(';')[0];

    const login2 = await agent
      .post('/api/auth/login')
      .set('x-csrf-token', csrfToken)
      .send({ email, password: 'StrongPassword123!' });
    expect(login2.status).toBe(200);
    const sid2 = (login2.headers['set-cookie'] as unknown as string[])
      .find((c) => c.startsWith('apb_sid='))!
      .split(';')[0];

    expect(sid2).not.toBe(sid1);

    // Old session ID must no longer work
    const oldCheck = await request(app).get('/api/auth/me').set('Cookie', sid1);
    expect(oldCheck.status).toBe(401);

    // New session ID must work
    const newCheck = await request(app).get('/api/auth/me').set('Cookie', sid2);
    expect(newCheck.status).toBe(200);
  });

  it('refuses to seed demo accounts with known passwords in production', async () => {
    expect(() => assertSafeSeedEnvironment('production')).toThrow(/production/i);
    await expect(runSeed(prisma, 'production')).rejects.toThrow(/production/i);
  });

  it('returns 400 INVALID_JSON instead of 500 on malformed JSON bodies', async () => {
    const agent = request.agent(app);
    const csrfToken = await getCsrf(agent);

    const res = await agent
      .post('/api/auth/login')
      .set('x-csrf-token', csrfToken)
      .set('Content-Type', 'application/json')
      .send('{"email": "broken');

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_JSON');
  });

  it('rejects dev placeholder secrets when NODE_ENV=production', () => {
    expect(() =>
      parseEnv({
        ...process.env,
        NODE_ENV: 'production',
        SESSION_SECRET: 'dev-session-secret-change-me-in-production-32chars',
      }),
    ).toThrow(/Invalid environment variables/i);

    const validProd = parseEnv({
      ...process.env,
      NODE_ENV: 'production',
      SESSION_SECRET: 'prod-unique-session-secret-9f8e7d6c5b4a3210',
      CSRF_SECRET: 'prod-unique-csrf-secret-1234567890abcdef',
      INTERNAL_PROXY_SECRET: 'prod-unique-proxy-secret-abcdef1234567890',
    });
    expect(validProd.NODE_ENV).toBe('production');
  });

  it('uses x-forwarded-client-ip when proxy secret is valid even if a hosting LB appends its own IP', async () => {
    const proxiedApp = createApp();
    const agentA = request.agent(proxiedApp);
    const csrfA = await getCsrf(agentA);

    for (let i = 0; i < 15; i += 1) {
      const res = await agentA
        .post('/api/auth/login')
        .set('x-csrf-token', csrfA)
        .set(INTERNAL_PROXY_HEADER, env.INTERNAL_PROXY_SECRET)
        .set(PROXY_CLIENT_IP_HEADER, '203.0.113.50')
        .set('x-forwarded-for', '203.0.113.50, 198.51.100.250')
        .send({ email: 'lb-user-a@example.com', password: 'WrongPassword123!' });
      expect(res.status).toBe(401);
    }

    // User A is blocked even though LB appended 198.51.100.250
    const blockedA = await agentA
      .post('/api/auth/login')
      .set('x-csrf-token', csrfA)
      .set(INTERNAL_PROXY_HEADER, env.INTERNAL_PROXY_SECRET)
      .set(PROXY_CLIENT_IP_HEADER, '203.0.113.50')
      .set('x-forwarded-for', '203.0.113.50, 198.51.100.250')
      .send({ email: 'lb-user-a@example.com', password: 'WrongPassword123!' });
    expect(blockedA.status).toBe(429);

    // User B behind the exact same hosting LB (198.51.100.250) is NOT blocked
    const agentB = request.agent(proxiedApp);
    const csrfB = await getCsrf(agentB);
    const okB = await agentB
      .post('/api/auth/login')
      .set('x-csrf-token', csrfB)
      .set(INTERNAL_PROXY_HEADER, env.INTERNAL_PROXY_SECRET)
      .set(PROXY_CLIENT_IP_HEADER, '203.0.113.51')
      .set('x-forwarded-for', '203.0.113.51, 198.51.100.250')
      .send({ email: 'lb-user-b@example.com', password: 'WrongPassword123!' });
    expect(okB.status).toBe(401);

    // Direct request trying to spoof x-forwarded-client-ip WITHOUT proxy secret shares direct bucket
    const directSpoof = await agentA
      .post('/api/auth/login')
      .set('x-csrf-token', csrfA)
      .set(PROXY_CLIENT_IP_HEADER, '203.0.113.99')
      .send({ email: 'direct-spoof@example.com', password: 'WrongPassword123!' });
    expect(directSpoof.status).toBe(401);
  });

  it('parses RUN_WORKER defaulting to false while allowing true and rejecting invalid values', () => {
    const baseEnv = { ...process.env };
    delete baseEnv.RUN_WORKER;
    expect(parseEnv(baseEnv).RUN_WORKER).toBe(false);
    expect(parseEnv({ ...baseEnv, RUN_WORKER: '' }).RUN_WORKER).toBe(false);
    expect(parseEnv({ ...baseEnv, RUN_WORKER: 'false' }).RUN_WORKER).toBe(false);
    expect(parseEnv({ ...baseEnv, RUN_WORKER: 'true' }).RUN_WORKER).toBe(true);
    expect(() => parseEnv({ ...baseEnv, RUN_WORKER: 'yes' })).toThrow(/Invalid environment variables/i);
  });

  it('validates env passwords and idempotently seeds demo businesses without customer bookings', async () => {
    await expect(runProductionDemoSeed(prisma, {})).rejects.toThrow(/Invalid demo seed configuration/i);
    await expect(
      runProductionDemoSeed(prisma, {
        DEMO_OWNER_PASSWORD: 'short',
        DEMO_CLINIC_OWNER_PASSWORD: 'StrongClinicOwnerPassword!99',
      }),
    ).rejects.toThrow(/Invalid demo seed configuration/i);
    await expect(
      runProductionDemoSeed(prisma, {
        DEMO_OWNER_PASSWORD: 'Password123!',
        DEMO_CLINIC_OWNER_PASSWORD: 'StrongClinicOwnerPassword!99',
      }),
    ).rejects.toThrow(/Invalid demo seed configuration/i);

    const suffix = `${Date.now()}`;
    const salonEmail = `prod-demo-salon-${suffix}@example.com`;
    const clinicEmail = `prod-demo-clinic-${suffix}@example.com`;
    const conflictingEmail = `prod-demo-conflict-${suffix}@example.com`;
    createdEmails.push(salonEmail, clinicEmail, conflictingEmail);

    const firstPassword = 'ProdSalonOwner#Secret2026!';
    const clinicPassword = 'ProdClinicOwner#Secret2026!';

    const firstRun = await runProductionDemoSeed(
      prisma,
      {
        DEMO_OWNER_EMAIL: salonEmail,
        DEMO_OWNER_PASSWORD: firstPassword,
        DEMO_CLINIC_OWNER_EMAIL: clinicEmail,
        DEMO_CLINIC_OWNER_PASSWORD: clinicPassword,
      },
      { slugSuffix: suffix },
    );
    expect(firstRun.businesses).toHaveLength(2);
    expect(firstRun.businesses[0]).toMatchObject({
      slug: `serene-studio-${suffix}`,
      serviceCount: 3,
      availabilityCount: 6,
    });
    expect(firstRun.businesses[1]).toMatchObject({
      slug: `apex-care-clinic-${suffix}`,
      serviceCount: 1,
      availabilityCount: 5,
    });

    // Running twice with the same env vars is completely idempotent (no duplicates, same IDs)
    const secondRun = await runProductionDemoSeed(
      prisma,
      {
        DEMO_OWNER_EMAIL: salonEmail,
        DEMO_OWNER_PASSWORD: firstPassword,
        DEMO_CLINIC_OWNER_EMAIL: clinicEmail,
        DEMO_CLINIC_OWNER_PASSWORD: clinicPassword,
      },
      { slugSuffix: suffix },
    );
    expect(secondRun).toEqual(firstRun);

    // Zero bookings or customer accounts created for the demo businesses
    const demoBookings = await prisma.booking.count({
      where: { businessId: { in: firstRun.businesses.map((b) => b.id) } },
    });
    expect(demoBookings).toBe(0);

    // Different owner trying to claim the same slug fails safely instead of hijacking ownership
    await expect(
      runProductionDemoSeed(
        prisma,
        {
          DEMO_OWNER_EMAIL: conflictingEmail,
          DEMO_OWNER_PASSWORD: firstPassword,
          DEMO_CLINIC_OWNER_EMAIL: clinicEmail,
          DEMO_CLINIC_OWNER_PASSWORD: clinicPassword,
        },
        { slugSuffix: suffix },
      ),
    ).rejects.toThrow(/already assigned to another owner/i);

    // Rotating DEMO_OWNER_PASSWORD updates login credentials cleanly
    const rotatedPassword = 'RotatedSalonOwner#Secret2026!';
    await runProductionDemoSeed(
      prisma,
      {
        DEMO_OWNER_EMAIL: salonEmail,
        DEMO_OWNER_PASSWORD: rotatedPassword,
        DEMO_CLINIC_OWNER_EMAIL: clinicEmail,
        DEMO_CLINIC_OWNER_PASSWORD: clinicPassword,
      },
      { slugSuffix: suffix },
    );

    const loginAgent = request.agent(app);
    const csrfToken = await getCsrf(loginAgent);
    const loginRes = await loginAgent
      .post('/api/auth/login')
      .set('x-csrf-token', csrfToken)
      .send({ email: salonEmail, password: rotatedPassword });
    expect(loginRes.status).toBe(200);
    expect(loginRes.body.user.role).toBe('OWNER');
  });
});
