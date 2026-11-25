import { createHmac, timingSafeEqual } from 'crypto';

/**
 * Short-lived tokens the dashboard's server issues to a browser so it can open
 * a live-events socket without ever seeing BOT_API_SECRET. Format:
 * base64url(JSON claims) + '.' + base64url(HMAC-SHA256). maestro-web has a
 * matching copy of createWebToken; keep the two in step.
 */
export interface WebTokenClaims {
    /** Discord user id */
    userId: string;
    /** Guild ids the user may subscribe to */
    guilds: string[];
    /** Expiry, milliseconds since epoch */
    exp: number;
}

// Domain-separates these signatures from any other use of the secret
const CONTEXT = 'maestro-web-token.v1.';

const signature = (payload: string, secret: string): string =>
    createHmac('sha256', secret).update(CONTEXT + payload).digest('base64url');

export const createWebToken = (claims: WebTokenClaims, secret: string): string => {
    const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
    return `${payload}.${signature(payload, secret)}`;
};

const isClaims = (value: unknown): value is WebTokenClaims => {
    if (typeof value !== 'object' || value === null)
        return false;
    const { userId, guilds, exp } = value as Record<string, unknown>;
    return typeof userId === 'string'
        && Array.isArray(guilds) && guilds.every(g => typeof g === 'string')
        && typeof exp === 'number';
};

/** Returns the claims if the token is genuine and unexpired, otherwise null. */
export const verifyWebToken = (token: unknown, secret: string, now = Date.now()): WebTokenClaims | null => {
    if (typeof token !== 'string')
        return null;
    const [payload, provided, extra] = token.split('.');
    if (!payload || !provided || extra !== undefined)
        return null;

    const expected = Buffer.from(signature(payload, secret));
    const actual = Buffer.from(provided);
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected))
        return null;

    try {
        const claims: unknown = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
        if (!isClaims(claims) || claims.exp <= now)
            return null;
        return claims;
    } catch {
        return null;
    }
};
