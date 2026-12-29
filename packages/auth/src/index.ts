import { createRemoteJWKSet, customFetch, jwtVerify, type JWTPayload } from 'jose';

export interface CognitoVerifierOptions {
  region: string;
  userPoolId: string;
  /** App client ID: the expected `aud` of ID tokens and `client_id` of access tokens. */
  clientId: string;
  /**
   * Base URL that serves the pool's OIDC discovery document. Defaults to the real Cognito
   * issuer. With AWS Emulator set it to `AWS_ENDPOINT_URL`: the emulator signs tokens with the
   * real issuer string but serves discovery and keys itself (and, since 1.0.1340, names its own
   * URL as the discovery issuer).
   */
  endpointUrl?: string | undefined;
  /** Injected for tests. */
  fetch?: typeof fetch;
}

export interface VerifiedIdentity {
  subject: string;
  tenant: string;
  tokenUse: 'id' | 'access';
  claims: JWTPayload;
}

export class TokenRejectedError extends Error {
  override name = 'TokenRejectedError';
}

/** The issuer Cognito puts in every token for this pool, on AWS and on the emulator. */
export const cognitoIssuer = (region: string, userPoolId: string) =>
  `https://cognito-idp.${region}.amazonaws.com/${userPoolId}`;

/**
 * Verifies Cognito JWTs: RS256 signature against the pool's JWKS, issuer, audience/client,
 * token use and expiry, and requires a tenant. The JWKS location always comes from OIDC
 * discovery on the configured endpoint, so the same code never reaches real AWS when it runs
 * against the emulator.
 */
export function createCognitoVerifier(opts: CognitoVerifierOptions) {
  const issuer = cognitoIssuer(opts.region, opts.userPoolId);
  const discoveryBase = opts.endpointUrl
    ? `${opts.endpointUrl.replace(/\/+$/, '')}/${opts.userPoolId}`
    : issuer;
  const doFetch = opts.fetch ?? fetch;
  // On AWS discovery must name the real issuer. On the emulator it may instead name the
  // endpoint's own URL for the pool; tokens are still checked against the real issuer below.
  const allowedDiscoveryIssuers = new Set([issuer, discoveryBase]);
  // Token issuers: always the real Cognito issuer. AWS Emulator 1.0.1502+ also signs tokens with
  // its own URL as issuer, which is accepted only when an emulator endpoint is configured (the
  // emulator lane); on AWS, endpointUrl is unset and only the real issuer passes.
  const tokenIssuers = opts.endpointUrl ? [issuer, discoveryBase] : [issuer];

  let jwks: Promise<ReturnType<typeof createRemoteJWKSet>> | undefined;
  const keys = () =>
    (jwks ??= (async () => {
      const res = await doFetch(`${discoveryBase}/.well-known/openid-configuration`);
      if (!res.ok) throw new Error(`OIDC discovery failed: HTTP ${res.status}`);
      const doc = (await res.json()) as { issuer?: string; jwks_uri?: string };
      if (!doc.issuer || !allowedDiscoveryIssuers.has(doc.issuer)) {
        throw new Error(`OIDC discovery issuer mismatch: expected ${issuer}, got ${doc.issuer}`);
      }
      if (!doc.jwks_uri) throw new Error('OIDC discovery document has no jwks_uri');
      if (new URL(doc.jwks_uri).origin !== new URL(discoveryBase).origin) {
        throw new Error(`OIDC discovery jwks_uri is on another host: ${doc.jwks_uri}`);
      }
      return createRemoteJWKSet(new URL(doc.jwks_uri), { [customFetch]: doFetch });
    })().catch((err: unknown) => {
      jwks = undefined; // retry discovery on the next call
      throw err;
    }));

  return async function verify(token: string): Promise<VerifiedIdentity> {
    let payload: JWTPayload;
    try {
      ({ payload } = await jwtVerify(token, await keys(), {
        issuer: tokenIssuers,
        algorithms: ['RS256'],
        clockTolerance: 5,
      }));
    } catch (err) {
      throw new TokenRejectedError(`token rejected: ${(err as Error).message}`);
    }

    const tokenUse = payload.token_use;
    if (tokenUse === 'id') {
      if (payload.aud !== opts.clientId) throw new TokenRejectedError('token rejected: audience');
    } else if (tokenUse === 'access') {
      if (payload.client_id !== opts.clientId)
        throw new TokenRejectedError('token rejected: client');
    } else {
      throw new TokenRejectedError('token rejected: token_use');
    }

    const tenant = payload['custom:tenant'];
    if (typeof tenant !== 'string' || tenant.length === 0) {
      throw new TokenRejectedError('token rejected: no tenant');
    }
    if (!payload.sub) throw new TokenRejectedError('token rejected: no subject');
    return { subject: payload.sub, tenant, tokenUse, claims: payload };
  };
}
