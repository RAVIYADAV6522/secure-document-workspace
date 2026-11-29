import { Router, type RequestHandler } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { config } from './config.js';
import { HttpError } from './errors.js';
import { Group, User, type IUser } from './models.js';

export interface AuthContext {
  user: Pick<IUser, '_id' | 'name' | 'email' | 'role'>;
  groupIds: string[];
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      auth?: AuthContext;
    }
  }
}

export const COOKIE = 'sid';

export function signSession(userId: string) {
  // Only the user id goes in the token. Role and groups are read from the DB on every request.
  return jwt.sign({ sub: userId }, config.jwtSecret, { expiresIn: Math.floor(config.sessionMaxAgeMs / 1000) });
}

/**
 * Loads the CURRENT user and group memberships from MongoDB on every request, so role and group
 * changes take effect on the very next action.
 */
export const authenticate: RequestHandler = async (req, _res, next) => {
  const token = req.cookies?.[COOKIE];
  if (!token) throw new HttpError(401, 'Please sign in.');
  let sub: string;
  try {
    const payload = jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'] });
    if (typeof payload === 'string' || typeof payload.sub !== 'string') throw new Error('bad token');
    sub = payload.sub;
  } catch {
    throw new HttpError(401, 'Your session has expired. Please sign in again.');
  }
  req.auth = await loadAuth(sub);
  next();
};

export async function loadAuth(userId: string): Promise<AuthContext> {
  const user = await User.findById(userId).select('name email role').lean();
  if (!user) throw new HttpError(401, 'Your session is no longer valid. Please sign in again.');
  const groups = await Group.find({ memberIds: user._id }).select('_id').lean();
  return { user, groupIds: groups.map((g) => String(g._id)) };
}

export const requireAdmin: RequestHandler = (req, _res, next) => {
  if (req.auth?.user.role !== 'admin') throw new HttpError(403, 'Only admins can do this.');
  next();
};

// Simple in-memory throttle on FAILED logins (per instance, see ARCHITECTURE §9).
const failures = new Map<string, { count: number; resetAt: number }>();
const MAX_FAILURES = 10;
function assertNotThrottled(key: string) {
  const f = failures.get(key);
  if (f && f.resetAt > Date.now() && f.count >= MAX_FAILURES) {
    throw new HttpError(429, 'Too many failed sign-in attempts. Try again in a few minutes.');
  }
}
function recordFailure(key: string) {
  const now = Date.now();
  const f = failures.get(key);
  if (!f || f.resetAt < now) failures.set(key, { count: 1, resetAt: now + 15 * 60 * 1000 });
  else f.count++;
}

const loginBody = z.object({ email: z.string().email(), password: z.string().min(1) });

export const authRouter = Router();

authRouter.post('/login', async (req, res) => {
  const { email, password } = loginBody.parse(req.body);
  const key = `${req.ip}:${email.toLowerCase()}`;
  assertNotThrottled(key);
  const user = await User.findOne({ email: email.toLowerCase() });
  const ok = user ? await bcrypt.compare(password, user.passwordHash) : false;
  if (!user || !ok) {
    recordFailure(key);
    throw new HttpError(401, 'Incorrect email or password.');
  }
  failures.delete(key);
  res.cookie(COOKIE, signSession(String(user._id)), {
    httpOnly: true,
    sameSite: 'strict',
    secure: config.cookieSecure,
    maxAge: config.sessionMaxAgeMs,
    path: '/',
  });
  res.json({ user: { id: user._id, name: user.name, email: user.email, role: user.role } });
});

authRouter.post('/logout', (_req, res) => {
  res.clearCookie(COOKIE, { path: '/' });
  res.json({ ok: true });
});

authRouter.get('/me', authenticate, async (req, res) => {
  const { user, groupIds } = req.auth!;
  const groups = await Group.find({ _id: { $in: groupIds } }).select('name').lean();
  res.json({
    user: { id: user._id, name: user.name, email: user.email, role: user.role },
    groups: groups.map((g) => ({ id: g._id, name: g.name })),
  });
});
