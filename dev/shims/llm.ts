/** Forge LLM only answers inside a deployed app, so the preview reports it as unavailable. */
export const list = async (): Promise<never> => { throw new Error('Forge LLM is not available in the local preview'); };
export const chat = list;
