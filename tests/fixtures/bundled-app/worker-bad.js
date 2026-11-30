// Fixture Worker (bad): one page whose script is the widget function injected as text.
import { widget } from './widget.js';

export default { fetch: () => new Response(`<!doctype html><title>fixture</title><button id="ok">fine</button><script>(${widget.toString()})(document.body);</script>`, { headers: { 'content-type': 'text/html' } }) };
