// Empties the service's queues (and their dead-letter queues) on the local Service Bus emulator, so
// one benchmark run cannot leave work for the next.
//
//   npx tsx scripts/sb-purge.ts
import { ServiceBusClient } from '@azure/service-bus';

const CONNECTION =
  process.env.SB_CONNECTION ??
  'Endpoint=sb://localhost;SharedAccessKeyName=RootManageSharedAccessKey;SharedAccessKey=SAS_KEY_VALUE;UseDevelopmentEmulator=true;';
const QUEUES = ['hrds.notifications.inbound', 'hrds.notifications.outbound'];

const client = new ServiceBusClient(CONNECTION);
for (const queue of QUEUES) {
  for (const subQueueType of [undefined, 'deadLetter'] as const) {
    const receiver = client.createReceiver(queue, { receiveMode: 'receiveAndDelete', subQueueType });
    let total = 0;
    for (;;) {
      const batch = await receiver.receiveMessages(500, { maxWaitTimeInMs: 2000 });
      if (batch.length === 0) break;
      total += batch.length;
    }
    await receiver.close();
    console.log(`${queue}${subQueueType ? ' (dead letter)' : ''}: removed ${total}`);
  }
}
await client.close();
