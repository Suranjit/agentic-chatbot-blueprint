import { DEMO_USERS_FILE, seedDemoUsers } from './src/seed.js';

const users = await seedDemoUsers();
process.stdout.write(`Demo users (saved in ${DEMO_USERS_FILE}):\n`);
for (const u of users)
  process.stdout.write(
    `  ${u.username.padEnd(6)} tenant ${u.tenant.padEnd(7)} password ${u.password}\n`,
  );
