import type { PublicConfig } from './api';

export interface SignedIn {
  idToken: string;
  username: string;
  tenant: string;
}

const KEY = 'chatbot.session';

/**
 * Sign in with Cognito's USER_PASSWORD_AUTH flow: a plain, unsigned JSON call, the same on AWS
 * and on the emulator. Production stages turn this flow off in favor of SRP or the hosted UI.
 */
export async function signIn(
  cfg: PublicConfig,
  username: string,
  password: string,
): Promise<SignedIn> {
  const r = await fetch(cfg.cognitoUrl, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-amz-json-1.1',
      'x-amz-target': 'AWSCognitoIdentityProviderService.InitiateAuth',
    },
    body: JSON.stringify({
      AuthFlow: 'USER_PASSWORD_AUTH',
      ClientId: cfg.userPoolClientId,
      AuthParameters: { USERNAME: username, PASSWORD: password },
    }),
  });
  const data = (await r.json().catch(() => ({}))) as {
    AuthenticationResult?: { IdToken?: string };
    message?: string;
  };
  const idToken = data.AuthenticationResult?.IdToken;
  if (!r.ok || !idToken) throw new Error(data.message ?? 'Sign-in failed');
  const claims = JSON.parse(
    atob(idToken.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/')),
  ) as Record<string, unknown>;
  const s: SignedIn = {
    idToken,
    username: String(claims['cognito:username'] ?? username),
    tenant: String(claims['custom:tenant'] ?? ''),
  };
  // Tab-scoped storage for the demo. A production app should use the hosted UI with PKCE.
  sessionStorage.setItem(KEY, JSON.stringify(s));
  return s;
}

export function restore(): SignedIn | undefined {
  try {
    const s = JSON.parse(sessionStorage.getItem(KEY) ?? '') as SignedIn;
    const exp = (
      JSON.parse(atob(s.idToken.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/'))) as {
        exp: number;
      }
    ).exp;
    return exp * 1000 > Date.now() + 30_000 ? s : undefined;
  } catch {
    return undefined;
  }
}

export function signOut() {
  sessionStorage.removeItem(KEY);
}
