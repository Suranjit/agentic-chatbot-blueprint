import {
  AdminGetUserCommand,
  CognitoIdentityProviderClient,
} from '@aws-sdk/client-cognito-identity-provider';
import { loadResources } from '@chatbot/core';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createUser, resetPassword, type TestUser } from './users.js';

/** Demo credentials live in the git-ignored .aws-emulator/ directory, never in the repo. */
export const DEMO_USERS_FILE = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../.aws-emulator/demo-users.json',
);

const DEMO = [
  { username: 'alice', tenant: 'acme' },
  { username: 'bob', tenant: 'globex' },
];

/**
 * Make sure the demo users exist and their passwords are in DEMO_USERS_FILE. The emulator keeps
 * state in memory, so after a restart this recreates them with fresh passwords.
 */
export async function seedDemoUsers(): Promise<TestUser[]> {
  const res = await loadResources();
  const idp = new CognitoIdentityProviderClient({});
  let saved: { userPoolId?: string; users?: TestUser[] } = {};
  try {
    saved = JSON.parse(await readFile(DEMO_USERS_FILE, 'utf8')) as typeof saved;
  } catch {
    // first run
  }

  const users: TestUser[] = [];
  for (const d of DEMO) {
    const known =
      saved.userPoolId === res.userPoolId
        ? saved.users?.find((u) => u.username === d.username)
        : undefined;
    const exists = await idp
      .send(new AdminGetUserCommand({ UserPoolId: res.userPoolId, Username: d.username }))
      .then(() => true)
      .catch(() => false);
    // Saved and present: reuse. Present but its password isn't saved here (another stage or a
    // deleted file): set a new one. Missing (the emulator restarted): create it.
    users.push(
      exists
        ? (known ?? (await resetPassword(res.userPoolId, d.username, d.tenant)))
        : await createUser(res.userPoolId, d.username, d.tenant),
    );
  }
  await mkdir(dirname(DEMO_USERS_FILE), { recursive: true });
  await writeFile(DEMO_USERS_FILE, JSON.stringify({ userPoolId: res.userPoolId, users }, null, 2), {
    mode: 0o600,
  });
  return users;
}

export async function readDemoUsers(): Promise<TestUser[]> {
  return (JSON.parse(await readFile(DEMO_USERS_FILE, 'utf8')) as { users: TestUser[] }).users;
}
