import { afterAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { prisma } from '../src/lib/prisma.js';
import { redis } from '../src/lib/redis.js';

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
});
