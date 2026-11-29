import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { PublicUser, WorkspaceMember, WorkspaceRole } from '../../src/shared/types.ts';
import { getDb } from '../db/store.ts';

interface SessionRecord {
  token: string;
  userId: string;
  expiresAt: number;
}

const SESSION_TTL_MS = 1000 * 60 * 60 * 12; // 12 hours
const sessions = new Map<string, SessionRecord>();

export function createSessionToken(userId: string): string {
  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, {
    token,
    userId,
    expiresAt: Date.now() + SESSION_TTL_MS,
  });
  return token;
}

export function revokeSessionToken(token: string): void {
  sessions.delete(token);
}

export function resolveSessionUser(token: string): PublicUser | null {
  const record = sessions.get(token);
  if (!record) return null;
  if (Date.now() > record.expiresAt) {
    sessions.delete(token);
    return null;
  }
  const user = getDb().users.find((u) => u.id === record.userId);
  if (!user) return null;
  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    createdAt: user.createdAt,
  };
}

export interface AuthenticatedRequest extends Request {
  user?: PublicUser;
  authToken?: string;
  workspaceMember?: WorkspaceMember;
}

export function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required. Missing Bearer token.' });
    return;
  }
  const token = authHeader.slice(7).trim();
  const user = resolveSessionUser(token);
  if (!user) {
    res.status(401).json({ error: 'Invalid or expired session token. Please sign in again.' });
    return;
  }
  req.user = user;
  req.authToken = token;
  next();
}

/**
 * Enforces workspace membership and RBAC permissions on every workspace-scoped endpoint.
 */
export function requireWorkspaceRole(allowedRoles: WorkspaceRole[]) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const workspaceId = req.params.workspaceId || (req.query.workspaceId as string) || (req.body?.workspaceId as string);
    if (!workspaceId || typeof workspaceId !== 'string') {
      res.status(400).json({ error: 'workspaceId is required.' });
      return;
    }
    const member = getDb().workspace_members.find(
      (m) => m.workspaceId === workspaceId && m.userId === req.user!.id
    );
    if (!member) {
      res.status(403).json({ error: 'Forbidden: you do not have access to this workspace.' });
      return;
    }
    if (!allowedRoles.includes(member.role)) {
      res.status(403).json({
        error: `Forbidden: role "${member.role}" is not authorized for this action. Required: ${allowedRoles.join(', ')}.`,
      });
      return;
    }
    req.workspaceMember = member;
    next();
  };
}
