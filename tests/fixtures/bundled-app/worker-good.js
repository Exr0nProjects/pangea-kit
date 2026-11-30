// Fixture Worker (good): one page whose script is the widget function injected as text.
import { widget } from './widget.js';
import { injectFn } from '../../../lib/inject.js';
export default { fetch: () => new Response(`<!doctype html><title>fixture</title><button id="ok">fine</button><script>(${injectFn(widget)})(document.body);</script>`, { headers: { 'content-type': 'text/html' } }) };
