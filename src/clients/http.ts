import type { ZodType } from 'zod';
import { RidianError } from '../shared/errors';

/** The part of a fetch response that Ridian uses. Forge and browser responses both fit it. */
export interface HttpResponse {
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}

export function parseBody<T>(schema: ZodType<T>, body: string, source: string): T {
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    throw new RidianError('BAD_UPSTREAM_RESPONSE', `${source} sent a reply that is not valid JSON.`, 'Try again in a minute.', true);
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    console.error(`[ridian] unexpected ${source} payload`, parsed.error.issues.slice(0, 5));
    throw new RidianError('BAD_UPSTREAM_RESPONSE', `${source} sent a reply in a shape Ridian does not recognise.`, 'Its API may have changed. Check the app logs for the field names.', false);
  }
  return parsed.data;
}

/** Runs `work` over every item with a fixed number in flight. Results keep their order. */
export async function mapLimit<T, R>(items: T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const index = next++;
        results[index] = await work(items[index]!);
      }
    }),
  );
  return results;
}
