import { readFileSync } from 'node:fs';
import { summarizeNavigationCapture, type NavigationCapture } from '../src/lib/navigationPerfSummary';

const [input, ...options] = process.argv.slice(2);
if (!input || input === '--help') {
  console.log('node --import tsx scripts/navigationPerformanceBaseline.ts capture.json --device=MODEL --build=BUILD-ID --network=wifi');
  process.exit(input ? 0 : 1);
}
const context = Object.fromEntries(options.map(option => {
  const match = /^--(device|build|network)=(.+)$/.exec(option);
  if (!match) throw new Error('Allowed context: --device=MODEL --build=BUILD-ID --network=CONDITION');
  return [match[1], match[2]];
}));
for (const key of ['device', 'build', 'network']) {
  if (!context[key]) throw new Error(`Missing --${key}=...; do not aggregate unidentified hardware/build/network`);
}
const capture = JSON.parse(readFileSync(input, 'utf8')) as NavigationCapture;
const summary = summarizeNavigationCapture(capture);
console.log(JSON.stringify({ context, ...summary }, null, 2));
if (summary.quality.truncated || !summary.quality.completeCapture) process.exitCode = 2;
