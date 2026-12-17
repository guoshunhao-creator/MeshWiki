import { chatgptAdapter } from '@meshwiki/capture';
import { runCapture } from '../lib/capture-runner';

export default defineContentScript({
  matches: ['https://chatgpt.com/*', 'https://chat.openai.com/*'],
  runAt: 'document_idle',
  main(ctx) {
    runCapture(chatgptAdapter, ctx);
  },
});
