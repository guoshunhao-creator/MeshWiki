import { claudeAdapter } from '@meshwiki/capture';
import { runCapture } from '../lib/capture-runner';

export default defineContentScript({
  matches: ['https://claude.ai/*'],
  runAt: 'document_idle',
  main(ctx) {
    runCapture(claudeAdapter, ctx);
  },
});
