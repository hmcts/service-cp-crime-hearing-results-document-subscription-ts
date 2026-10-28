// Prints every audit message published to the Artemis topic, with its CPPNAME property. Used to
// compare what the Java and TypeScript services send. Usage: tsx scripts/audit-listen.ts [seconds]
import { readFileSync } from 'node:fs';
import rhea, { type EventContext } from 'rhea';

type AmqpMessage = { body: unknown; application_properties?: Record<string, unknown> };

const seconds = Number(process.argv[2] ?? 30);
const connection = rhea.create_container().connect({
  host: process.env.ARTEMIS_HOST ?? 'localhost',
  port: 61616,
  transport: 'tls',
  ca: readFileSync(new URL('../stack/certs/ca.pem', import.meta.url)),
  checkServerIdentity: () => undefined,
});
connection.open_receiver({ source: { address: 'jms.topic.auditing.event', capabilities: ['topic'] } });
connection.on('receiver_open', () => console.error('listening'));
connection.on('message', (context: EventContext) => {
  const message = context.message as AmqpMessage;
  const body = Buffer.isBuffer(message.body) ? message.body.toString() : String(message.body);
  console.log(JSON.stringify({ CPPNAME: message.application_properties?.CPPNAME, body: JSON.parse(body) as unknown }));
});
setTimeout(() => connection.close(), seconds * 1000);
