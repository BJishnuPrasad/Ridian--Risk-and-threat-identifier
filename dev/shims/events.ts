export class Queue {
  async push(event: { body: unknown }) {
    // Imported late, because the consumer and the resolver import each other's modules.
    const { analysisConsumer } = await import('../../src/index');
    setTimeout(() => void analysisConsumer({ body: event.body } as never), 50);
    return { jobId: 'local' };
  }
}
