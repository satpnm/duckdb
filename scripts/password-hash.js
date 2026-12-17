import { hashPassword } from '../src/auth/password.js';

// Read from redirected stdin so passwords stay out of the command line.
if (process.stdin.isTTY) {
  process.stderr.write('Provide the password on standard input.\n');
  process.exitCode = 1;
} else {
  let value = '';
  for await (const chunk of process.stdin.setEncoding('utf8')) {
    value += chunk;
    if (value.length > 1026) throw new Error('Password exceeds 1024 characters');
  }
  const password = value.replace(/\r?\n$/, '');
  if (!password || password.length > 1024) throw new Error('Password must contain 1–1024 characters');
  process.stdout.write(`${await hashPassword(password)}\n`);
}
