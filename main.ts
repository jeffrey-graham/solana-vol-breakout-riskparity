import { runBars } from './vendor/makefun-bars.ts';
import { createBot } from './src/strategy.ts';

await runBars(createBot());
