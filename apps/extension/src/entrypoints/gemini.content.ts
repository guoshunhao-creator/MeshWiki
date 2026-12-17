import { geminiAdapter } from '@meshwiki/capture';
import { runCapture } from '../lib/capture-runner';

export default defineContentScript({
  matches: ['https://gemini.google.com/*'],
  runAt: 'document_idle',
  main(ctx) {
    runCapture(geminiAdapter, ctx);
  },
});
