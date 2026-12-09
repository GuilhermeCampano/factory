// Module hook: the Agent SDK resolves to the scripted fake, so no test ever calls a real model.
export async function resolve(specifier, context, next) {
  if (specifier === '@anthropic-ai/claude-agent-sdk')
    return { url: new URL('./sdk.mjs', import.meta.url).href, shortCircuit: true };
  return next(specifier, context);
}
