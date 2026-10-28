// Measures the local Service Bus emulator on its own: sends to the inbound queue for 5 s at 1, 10 and
// 50 concurrent sends, with no service involved, and prints the rate and send latency at each level.
// Purge the queue afterwards (scripts/sb-purge.ts).
//
//   npx tsx scripts/sb-emulator-probe.ts
import { ServiceBusClient } from '@azure/service-bus';

const CONNECTION =
  process.env.SB_CONNECTION ??
  'Endpoint=sb://localhost;SharedAccessKeyName=RootManageSharedAccessKey;SharedAccessKey=SAS_KEY_VALUE;UseDevelopmentEmulator=true;';
const SECONDS = 5;

const client = new ServiceBusClient(CONNECTION);
const sender = client.createSender('hrds.notifications.inbound');
await sender.sendMessages({ body: Buffer.from('warm-up') });

for (const concurrency of [1, 10, 50]) {
  const latencies: number[] = [];
  const started = Date.now();
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (Date.now() - started < SECONDS * 1000) {
        const sent = Date.now();
        await sender.sendMessages({ body: Buffer.from('{"probe":true}') });
        latencies.push(Date.now() - sent);
      }
    }),
  );
  latencies.sort((a, b) => a - b);
  const rate = latencies.length / ((Date.now() - started) / 1000);
  console.log(
    `concurrency ${concurrency}: ${rate.toFixed(0)} msg/s, p50 ${latencies[latencies.length >> 1]} ms, max ${latencies.at(-1)} ms`,
  );
}
await client.close();
