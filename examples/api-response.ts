// Run with Node.js 22.18 or later: node examples/api-response.ts
// Finds the empty fields of an API response, then explains an error that one of them caused.
import { createNullTracer } from 'wisen-nulltrace';
import { monitor } from 'wisen-nulltrace/proxy';
import { explainError, scanNullish } from 'wisen-nulltrace/tools';

interface Order {
  id: number;
  customer: { name: string; address: { city: string } | null };
}
const response = JSON.parse('{"orders":[{"id":1,"customer":{"name":"Priya","address":null}}]}') as {
  orders: Order[];
};

const { nullish, missing } = scanNullish(response, {
  required: ['orders.*.customer.address.city', 'orders.*.total'],
});
console.log(nullish.map(({ path, kind }) => `${path}: ${kind}`));
console.log(missing.map(({ path, kind }) => `${path}: ${kind}`));

const tracer = createNullTracer();
const { orders } = monitor(tracer, response, { label: 'response', deep: true });
try {
  for (const order of orders) console.log(order.customer.address!.city);
} catch (error) {
  console.log(explainError(error, tracer).text);
}
