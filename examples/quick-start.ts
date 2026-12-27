// Run with Node.js 22.18 or later: node examples/quick-start.ts
import { createNullTracer } from 'wisen-nulltrace';

interface User {
  id: number;
  profile?: { email?: string };
}
const users: User[] = [{ id: 1, profile: { email: 'a@example.com' } }, { id: 2 }];

const tracer = createNullTracer();
const trace = tracer.start('loadUserProfile');

// Tracked values carry their history, so the links are certain.
const user = trace.track(
  users.find((item) => item.id === 101),
  'getUser',
);
user.read('profile').read('email').expect('sendEmail');
const id = user.read('id').fallback(0, 'default id');

console.log(id.value); // 0
console.log(trace.explain());
console.log(`\n${trace.explain('tree')}`);
