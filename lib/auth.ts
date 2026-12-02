import { supabaseConfigured } from './supabase/env';
import { getRequestSession } from './supabase/request';

const COOKIE_NAME = 'radisson_session';
const SESSION_TTL_SECONDS = 60 * 60 * 12;

const encoder = new TextEncoder();

function bytesToHex(bytes: ArrayBuffer): string {
  return Array.from(new Uint8Array(bytes))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

async function hmac(value: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(value));
  return bytesToHex(signature);
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(value));
  return bytesToHex(digest);
}

export function authRequired(): boolean {
  return supabaseConfigured() || Boolean(process.env.APP_ACCESS_PIN);
}

async function hasSupabaseSession(request: Request): Promise<boolean> {
  if (!supabaseConfigured()) return false;
  return Boolean(await getRequestSession(request));
}

function sessionSecret(): string {
  return (
    process.env.APP_SESSION_SECRET ||
    `radisson-session-${process.env.APP_ACCESS_PIN ?? 'demo'}`
  );
}

export async function verifyPin(pin: string): Promise<boolean> {
  const expected = process.env.APP_ACCESS_PIN;
  if (!expected) return false;
  const [givenHash, expectedHash] = await Promise.all([sha256(pin), sha256(expected)]);
  if (givenHash.length !== expectedHash.length) return false;
  let difference = 0;
  for (let index = 0; index < givenHash.length; index += 1) {
    difference |= givenHash.charCodeAt(index) ^ expectedHash.charCodeAt(index);
  }
  return difference === 0;
}

export async function createSessionToken(): Promise<string> {
  const expiresAt = Date.now() + SESSION_TTL_SECONDS * 1000;
  const payload = `${expiresAt}.${crypto.randomUUID()}`;
  const signature = await hmac(payload, sessionSecret());
  return `${payload}.${signature}`;
}

export async function verifySessionToken(token: string | undefined | null): Promise<boolean> {
  if (!process.env.APP_ACCESS_PIN) return false;
  if (!token) return false;
  const parts = token.split('.');
  if (parts.length !== 3) return false;
  const [expiresAtRaw, nonce, signature] = parts;
  const expiresAt = Number(expiresAtRaw);
  if (!Number.isFinite(expiresAt) || expiresAt < Date.now()) return false;
  const expected = await hmac(`${expiresAtRaw}.${nonce}`, sessionSecret());
  if (signature.length !== expected.length) return false;
  let difference = 0;
  for (let index = 0; index < signature.length; index += 1) {
    difference |= signature.charCodeAt(index) ^ expected.charCodeAt(index);
  }
  return difference === 0;
}

export function readCookie(request: Request, name = COOKIE_NAME): string | null {
  const header = request.headers.get('cookie');
  if (!header) return null;
  for (const part of header.split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return decodeURIComponent(rest.join('='));
  }
  return null;
}

export async function isAuthenticated(request: Request): Promise<boolean> {
  if (await hasSupabaseSession(request)) return true;
  if (!authRequired()) return true;
  if (!process.env.APP_ACCESS_PIN) return false;
  return verifySessionToken(readCookie(request));
}

export function sessionCookie(token: string, secure = true): string {
  const flags = [
    `${COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${SESSION_TTL_SECONDS}`,
    ...(secure ? ['Secure'] : []),
  ];
  return flags.join('; ');
}

export function clearSessionCookie(): string {
  return `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

export { COOKIE_NAME };
