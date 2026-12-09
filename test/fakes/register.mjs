// `node --import ./test/fakes/register.mjs dist/server.js`: the server runs on the fake Agent SDK below.
import { register } from 'node:module';

register('./hooks.mjs', import.meta.url);
